// Détection des fléchettes par différence d'images.
// Principe : on garde une image de référence de la cible. Quand l'image redevient stable après un mouvement,
// les pixels qui ont changé par rapport à la référence forment la nouvelle fléchette. La pointe est l'extrémité
// la plus fine de cette tache (le fût et les ailettes sont plus larges côté joueur).
import { applyH } from './board.js';

const PW = 320; // largeur de traitement

export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Ce navigateur n'autorise pas la caméra ici. Ouvre la page en https (voir le README).");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  await video.play();
  await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
  return stream;
}

export class DartDetector {
  constructor(video, handlers) {
    this.video = video;
    this.h = handlers; // onDart({u,v,x,y}), onTakeout(), onState(state, info)
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.H = null; // normalisé -> mm
    this.threshold = 28; // différence de niveau de gris
    this.running = false;
    this.expecting = 'dart';
    this.dartsOnBoard = 0;
    this.lastDiff = null;
    this.state = 'off';
  }

  setCalibration(H) {
    this.H = H;
    this.mask = null;
  }

  setSensitivity(level) {
    // level 1 (peu sensible) .. 5 (très sensible)
    this.threshold = [44, 36, 28, 22, 17][Math.max(0, Math.min(4, level - 1))];
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.ref = null;
    this.prev = null;
    this.stableFrames = 0;
    this.sawMotion = false;
    const tick = () => {
      if (!this.running) return;
      try { this.step(); } catch (e) { console.error(e); }
      this.timer = setTimeout(tick, 90);
    };
    tick();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.setState('off');
  }

  /** Repart d'une cible vide (début de volée). */
  resetReference() {
    this.ref = null;
    this.emptyRef = null;
    this.dartsOnBoard = 0;
    this.expecting = 'dart';
  }

  setState(s, info) {
    if (s !== this.state || info) {
      this.state = s;
      this.h.onState?.(s, info);
    }
  }

  grab() {
    const v = this.video;
    if (!v.videoWidth) return null;
    const W = PW;
    const H = Math.round((PW * v.videoHeight) / v.videoWidth);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.mask = null;
      this.ref = null;
      this.prev = null;
    }
    this.ctx.drawImage(v, 0, 0, W, H);
    const d = this.ctx.getImageData(0, 0, W, H).data;
    const g = new Uint8ClampedArray(W * H);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 151 + d[j + 2] * 28) >> 8;
    return { g, W, H };
  }

  buildMask(W, H) {
    const m = new Uint8Array(W * H);
    let area = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let inside = 1;
        if (this.H) {
          const [bx, by] = applyH(this.H, (x + 0.5) / W, (y + 0.5) / H);
          inside = Math.hypot(bx, by) < 235 ? 1 : 0; // cible + couronne des numéros
        }
        m[y * W + x] = inside;
        area += inside;
      }
    }
    this.mask = m;
    this.maskArea = area;
  }

  countDiff(a, b, out) {
    const t = this.threshold;
    const m = this.mask;
    let c = 0;
    for (let i = 0; i < a.length; i++) {
      const on = m[i] && Math.abs(a[i] - b[i]) > t ? 1 : 0;
      if (out) out[i] = on;
      c += on;
    }
    return c;
  }

  step() {
    const f = this.grab();
    if (!f) return;
    const { g, W, H } = f;
    if (!this.mask) this.buildMask(W, H);
    if (!this.ref) {
      this.ref = g;
      this.emptyRef = g;
      this.prev = g;
      this.setState('ready');
      return;
    }
    const area = this.maskArea || W * H;
    const motion = this.countDiff(g, this.prev);
    this.prev = g;
    const moving = motion > Math.max(8, area * 0.0015);
    if (moving) {
      this.stableFrames = 0;
      this.sawMotion = true;
      this.setState('motion');
      return;
    }
    this.stableFrames++;
    if (this.stableFrames < 3) return; // ~0,3 s d'immobilité

    const minDart = Math.max(12, area * 0.0006);
    const maxDart = area * 0.06;

    // 1. Retrait des fléchettes : l'image ressemble de nouveau à la cible vide
    if (this.sawMotion && this.dartsOnBoard > 0) {
      const toEmpty = this.countDiff(g, this.emptyRef);
      if (toEmpty < minDart * 0.8) {
        this.sawMotion = false;
        this.ref = g;
        this.emptyRef = g;
        this.dartsOnBoard = 0;
        this.expecting = 'dart';
        this.setState('ready');
        this.h.onTakeout?.();
        return;
      }
    }

    const bin = new Uint8Array(W * H);
    const changed = this.countDiff(g, this.ref, bin);
    this.lastDiff = { bin, W, H };

    if (!this.sawMotion) {
      // Calme : on suit doucement les variations de lumière
      if (changed < minDart * 0.5) {
        this.ref = g;
        if (this.dartsOnBoard === 0) this.emptyRef = g;
      }
      if (this.state === 'motion') this.setState(this.expecting === 'takeout' ? 'takeout' : 'ready');
      return;
    }
    this.sawMotion = false;

    if (this.expecting === 'takeout') {
      this.setState('takeout');
      return;
    }
    if (changed < minDart) {
      this.setState('ready');
      return;
    }
    if (changed > maxDart) {
      this.setState('blocked');
      return;
    }
    const tip = this.findTip(bin, W, H);
    this.ref = g;
    if (!tip) {
      this.setState('ready');
      return;
    }
    this.dartsOnBoard++;
    const u = tip.x / W;
    const v = tip.y / H;
    const res = { u, v, pixels: changed, confidence: tip.confidence };
    if (this.H) [res.x, res.y] = applyH(this.H, u, v);
    this.setState('dart');
    this.h.onDart?.(res);
  }

  findTip(bin, W, H) {
    // Composantes connexes : on garde les morceaux assez gros (fût + ailettes)
    const seen = new Uint8Array(W * H);
    const pts = [];
    const stack = [];
    for (let i = 0; i < bin.length; i++) {
      if (!bin[i] || seen[i]) continue;
      const comp = [];
      stack.push(i);
      seen[i] = 1;
      while (stack.length) {
        const k = stack.pop();
        comp.push(k);
        const x = k % W;
        const y = (k / W) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (bin[n] && !seen[n]) {
              seen[n] = 1;
              stack.push(n);
            }
          }
        }
      }
      if (comp.length >= 5) for (const k of comp) pts.push(k);
    }
    if (pts.length < 6) return null;

    // Axe principal (ACP)
    let mx = 0, my = 0;
    for (const k of pts) { mx += k % W; my += (k / W) | 0; }
    mx /= pts.length; my /= pts.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (const k of pts) {
      const dx = (k % W) - mx;
      const dy = ((k / W) | 0) - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    const tr = sxx + syy;
    const det = sxx * syy - sxy * sxy;
    const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l2 = tr - l1;
    let vx = sxy, vy = l1 - sxx;
    if (Math.abs(vx) + Math.abs(vy) < 1e-9) { vx = 1; vy = 0; }
    const nrm = Math.hypot(vx, vy);
    vx /= nrm; vy /= nrm;
    const elong = Math.sqrt(l1 / Math.max(l2, 1e-6));

    let tmin = Infinity, tmax = -Infinity;
    const ts = pts.map((k) => {
      const t = ((k % W) - mx) * vx + (((k / W) | 0) - my) * vy;
      if (t < tmin) tmin = t;
      if (t > tmax) tmax = t;
      return t;
    });
    const len = tmax - tmin;
    if (elong < 1.6 || len < 4) {
      // Fléchette vue presque de face : le centre de la tache est la meilleure estimation
      return { x: mx, y: my, confidence: 0.4 };
    }
    // L'extrémité la plus fine est la pointe
    const band = len * 0.25;
    let nLow = 0, nHigh = 0;
    for (const t of ts) {
      if (t < tmin + band) nLow++;
      if (t > tmax - band) nHigh++;
    }
    const tipLow = nLow <= nHigh;
    const tEnd = tipLow ? tmin : tmax;
    // Moyenne des pixels tout au bout pour réduire le bruit
    let ex = 0, ey = 0, ec = 0;
    pts.forEach((k, i) => {
      if (Math.abs(ts[i] - tEnd) <= 1.5) { ex += k % W; ey += (k / W) | 0; ec++; }
    });
    const ratio = Math.min(nLow, nHigh) / Math.max(nLow, nHigh, 1);
    return { x: ex / ec + 0.5, y: ey / ec + 0.5, confidence: Math.min(1, (1 - ratio) * 1.5) };
  }
}
