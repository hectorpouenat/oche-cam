// Géométrie d'une cible de fléchettes réglementaire (dimensions en mm, origine au centre, y vers le bas)
export const R = {
  bullIn: 6.35,
  bullOut: 15.9,
  tripleIn: 99,
  tripleOut: 107,
  doubleIn: 162,
  doubleOut: 170,
};

// Ordre des secteurs dans le sens horaire en partant du haut
export const SECTORS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

// Points de calibration : bord extérieur du double, au milieu des secteurs 20, 6, 3 et 11
export const CALIB_NUMBERS = [20, 6, 3, 11];
export const CALIB_BOARD = [
  [0, -R.doubleOut],
  [R.doubleOut, 0],
  [0, R.doubleOut],
  [-R.doubleOut, 0],
];

/** Score d'une position (x, y) en mm. Renvoie {mult, num, value, label} */
export function scoreAt(x, y) {
  const r = Math.hypot(x, y);
  if (r <= R.bullIn) return hit(2, 25);
  if (r <= R.bullOut) return hit(1, 25);
  if (r > R.doubleOut) return hit(0, 0);
  let ang = (Math.atan2(x, -y) * 180) / Math.PI; // 0 = haut, sens horaire
  if (ang < 0) ang += 360;
  const num = SECTORS[Math.floor(((ang + 9) % 360) / 18)];
  if (r >= R.doubleIn) return hit(2, num);
  if (r >= R.tripleIn && r <= R.tripleOut) return hit(3, num);
  return hit(1, num);
}

export function hit(mult, num) {
  const value = mult * num;
  let label;
  if (mult === 0) label = 'Raté';
  else if (num === 25) label = mult === 2 ? 'Bull' : '25';
  else label = (mult === 3 ? 'T' : mult === 2 ? 'D' : 'S') + num;
  return { mult, num, value, label };
}

// ---------- Homographie ----------

/** Résout A x = b (Gauss avec pivot partiel) */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Homographie qui envoie src[i] -> dst[i] (4 points) */
export function homography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  return [...h, 1];
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

// ---------- Dessin ----------

const COLORS = {
  black: '#16181b',
  cream: '#efe4c8',
  red: '#d23a32',
  green: '#1f8a4c',
  wire: 'rgba(200,200,200,0.55)',
};

/** Dessine une cible dans un canvas 2D. tf(x,y) convertit des mm en pixels. */
export function drawBoard(ctx, size, opts = {}) {
  const s = size / 2 / 225; // 225 mm = rayon avec la zone des numéros
  const c = size / 2;
  ctx.save();
  ctx.translate(c, c);
  ctx.scale(s, s);
  ctx.fillStyle = '#0b0c0e';
  ctx.beginPath();
  ctx.arc(0, 0, 225, 0, Math.PI * 2);
  ctx.fill();
  const rings = [
    [R.doubleOut, R.doubleIn, true],
    [R.doubleIn, R.tripleOut, false],
    [R.tripleOut, R.tripleIn, true],
    [R.tripleIn, R.bullOut, false],
  ];
  for (let i = 0; i < 20; i++) {
    const a0 = ((i * 18 - 9 - 90) * Math.PI) / 180;
    const a1 = ((i * 18 + 9 - 90) * Math.PI) / 180;
    const dark = i % 2 === 0;
    for (const [ro, ri, scoring] of rings) {
      ctx.beginPath();
      ctx.arc(0, 0, ro, a0, a1);
      ctx.arc(0, 0, ri, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = scoring ? (dark ? COLORS.red : COLORS.green) : dark ? COLORS.black : COLORS.cream;
      ctx.fill();
    }
  }
  ctx.fillStyle = COLORS.green;
  ctx.beginPath();
  ctx.arc(0, 0, R.bullOut, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = COLORS.red;
  ctx.beginPath();
  ctx.arc(0, 0, R.bullIn, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = COLORS.wire;
  ctx.lineWidth = 0.8;
  for (const r of [R.doubleOut, R.doubleIn, R.tripleOut, R.tripleIn, R.bullOut, R.bullIn]) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = '#e9e9e9';
  ctx.font = '600 26px "Barlow Condensed", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 20; i++) {
    const a = ((i * 18 - 90) * Math.PI) / 180;
    ctx.fillText(String(SECTORS[i]), Math.cos(a) * 196, Math.sin(a) * 196);
  }
  if (opts.highlight) {
    for (const h of opts.highlight) {
      ctx.beginPath();
      ctx.arc(h.x, h.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = h.selected ? '#ffd23f' : '#3ad1ff';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#0b0c0e';
      ctx.stroke();
      ctx.fillStyle = '#0b0c0e';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.fillText(String(h.n), h.x, h.y + 0.5);
    }
  }
  ctx.restore();
  return { scale: s, center: c };
}

/** Dessine les anneaux et lignes de secteurs projetés sur l'image caméra (via Hinv : mm -> pixels) */
export function drawOverlay(ctx, Hinv, color = 'rgba(58,209,255,0.85)') {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  for (const r of [R.doubleOut, R.doubleIn, R.tripleOut, R.tripleIn, R.bullOut]) {
    ctx.beginPath();
    for (let k = 0; k <= 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      const [px, py] = applyH(Hinv, Math.cos(a) * r, Math.sin(a) * r);
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 20; i++) {
    const a = ((i * 18 - 9 - 90) * Math.PI) / 180;
    const [x0, y0] = applyH(Hinv, Math.cos(a) * R.bullOut, Math.sin(a) * R.bullOut);
    const [x1, y1] = applyH(Hinv, Math.cos(a) * R.doubleOut, Math.sin(a) * R.doubleOut);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.font = '600 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 20; i++) {
    const a = ((i * 18 - 90) * Math.PI) / 180;
    const [px, py] = applyH(Hinv, Math.cos(a) * 190, Math.sin(a) * 190);
    ctx.fillText(String(SECTORS[i]), px, py);
  }
  ctx.restore();
}
