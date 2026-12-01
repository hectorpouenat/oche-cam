import { scoreAt, hit, homography, applyH, drawBoard, drawOverlay, CALIB_BOARD, CALIB_NUMBERS } from './board.js';
import { createMatch, simulate, commitVolley, checkout, statLine, CRICKET_TARGETS } from './games.js';
import { startCamera, DartDetector } from './vision.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------------- Réglages persistants ----------------
const DEFAULTS = {
  game: 'x01',
  start: 501, inRule: 'single', outRule: 'double',
  roundLimit: 0,
  legsBestOf: 1, setsBestOf: 0,
  names: ['Joueur 1', 'Joueur 2'],
  useCamera: true, sensitivity: 3, voice: true,
  calib: null,
};
let cfg = { ...DEFAULTS };
try { Object.assign(cfg, JSON.parse(localStorage.getItem('ochecam') || '{}')); } catch {}
const save = () => { try { localStorage.setItem('ochecam', JSON.stringify(cfg)); } catch {} };

// ---------------- État ----------------
let match = null;
let history = []; // [{match, darts}]
let volley = []; // [{x, y, u, v, hit, low}]
let selected = -1;
let view = 'camera';
let debug = false;
let stream = null;
let detector = null;
let H = null; // normalisé -> mm
let wakeLock = null;

function show(id) {
  $$('.screen').forEach((s) => (s.hidden = s.id !== id));
  window.scrollTo(0, 0);
}

// ================= ÉCRAN DE RÉGLAGES =================
function renderSetup() {
  $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.game === cfg.game)));
  $('#settings-x01').hidden = cfg.game !== 'x01';
  $('#settings-cricket').hidden = cfg.game !== 'cricket';
  $$('#screen-setup .seg').forEach((seg) => {
    const v = String(cfg[seg.dataset.name]);
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  });
  const ol = $('#players');
  ol.innerHTML = '';
  cfg.names.forEach((name, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${i + 1}</span><input id="pname-${i}" maxlength="16" autocomplete="off"><button aria-label="Retirer">✕</button>`;
    const inp = li.querySelector('input');
    inp.value = name;
    inp.addEventListener('input', () => { cfg.names[i] = inp.value; save(); });
    li.querySelector('button').addEventListener('click', () => {
      if (cfg.names.length > 1) { cfg.names.splice(i, 1); save(); renderSetup(); }
    });
    ol.appendChild(li);
  });
  $('#player-count').textContent = `${cfg.names.length} / 8`;
  $('#add-player').disabled = cfg.names.length >= 8;
  $('#use-camera').checked = cfg.useCamera;
  $('#sensitivity').value = cfg.sensitivity;
  $('#voice').checked = cfg.voice;
  const cs = $('#calib-status');
  cs.textContent = cfg.calib ? 'Calibrée' : 'Non calibrée';
  cs.className = 'pill ' + (cfg.calib ? 'ok' : 'warn');
  $('#setup-hint').textContent = cfg.useCamera && !cfg.calib
    ? 'Calibre la caméra avant de jouer, ou décoche « Compter avec la caméra » pour saisir les fléchettes au toucher.'
    : '';
}

$$('.tab').forEach((t) => t.addEventListener('click', () => { cfg.game = t.dataset.game; save(); renderSetup(); }));
$$('#screen-setup .seg').forEach((seg) => seg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const v = b.dataset.v;
  cfg[seg.dataset.name] = isNaN(+v) ? v : +v;
  save();
  renderSetup();
}));
$('#add-player').addEventListener('click', () => {
  if (cfg.names.length < 8) { cfg.names.push(`Joueur ${cfg.names.length + 1}`); save(); renderSetup(); }
});
$('#use-camera').addEventListener('change', (e) => { cfg.useCamera = e.target.checked; save(); renderSetup(); });
$('#sensitivity').addEventListener('input', (e) => { cfg.sensitivity = +e.target.value; save(); detector?.setSensitivity(cfg.sensitivity); });
$('#voice').addEventListener('change', (e) => { cfg.voice = e.target.checked; save(); });
$('#open-calib').addEventListener('click', openCalib);
$('#start-game').addEventListener('click', startGame);

// ================= CAMÉRA =================
async function ensureCamera() {
  if (stream) return stream;
  stream = await startCamera($('#game-video'));
  $('#calib-video').srcObject = stream;
  await $('#calib-video').play().catch(() => {});
  const v = $('#game-video');
  const ratio = `${v.videoWidth} / ${v.videoHeight}`;
  $('#calib-stage').style.aspectRatio = ratio;
  $('#game-stage').style.aspectRatio = ratio;
  return stream;
}

function computeH() {
  H = cfg.calib ? homography(cfg.calib, CALIB_BOARD) : null;
  detector?.setCalibration(H);
}

function fitCanvas(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(c.clientWidth * dpr);
  const h = Math.round(c.clientHeight * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return { w, h, dpr };
}

// ================= CALIBRATION =================
let calibPts = null;
let drag = -1;
let calibLoop = 0;

function defaultCalib() {
  const v = $('#game-video');
  const k = v.videoWidth ? v.videoHeight / v.videoWidth : 9 / 16;
  const r = 0.36;
  return [[0.5, 0.5 - r], [0.5 + r * k, 0.5], [0.5, 0.5 + r], [0.5 - r * k, 0.5]];
}

async function openCalib() {
  show('screen-calib');
  $('#calib-error').hidden = true;
  try {
    await ensureCamera();
  } catch (e) {
    $('#calib-error').textContent = 'Caméra indisponible : ' + e.message;
    $('#calib-error').hidden = false;
    return;
  }
  calibPts = cfg.calib ? cfg.calib.map((p) => [...p]) : defaultCalib();
  cancelAnimationFrame(calibLoop);
  const loop = () => { drawCalib(); calibLoop = requestAnimationFrame(loop); };
  loop();
}

function drawCalib() {
  const c = $('#calib-canvas');
  const { w, h, dpr } = fitCanvas(c);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const px = calibPts.map(([u, v]) => [u * w, v * h]);
  const Hinv = homography(CALIB_BOARD, px);
  if (Hinv) {
    ctx.save();
    ctx.scale(1, 1);
    drawOverlay(ctx, Hinv);
    ctx.restore();
  }
  px.forEach(([x, y], i) => {
    ctx.beginPath();
    ctx.arc(x, y, 14 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = i === drag ? 'rgba(255,210,63,0.35)' : 'rgba(255,210,63,0.15)';
    ctx.fill();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#ffd23f';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 5 * dpr, y); ctx.lineTo(x + 5 * dpr, y);
    ctx.moveTo(x, y - 5 * dpr); ctx.lineTo(x, y + 5 * dpr);
    ctx.stroke();
    ctx.fillStyle = '#ffd23f';
    ctx.font = `700 ${15 * dpr}px system-ui`;
    ctx.textAlign = 'center';
    ctx.fillText(String(CALIB_NUMBERS[i]), x, y - 20 * dpr);
  });
  // Loupe pendant le glissement
  const loupe = $('#loupe');
  loupe.hidden = drag < 0;
  if (drag >= 0) {
    const v = $('#calib-video');
    const lc = loupe.getContext('2d');
    const [u, vv] = calibPts[drag];
    const sw = v.videoWidth * 0.08;
    lc.drawImage(v, u * v.videoWidth - sw / 2, vv * v.videoHeight - sw / 2, sw, sw, 0, 0, 160, 160);
    lc.strokeStyle = '#ffd23f';
    lc.lineWidth = 1.5;
    lc.beginPath();
    lc.moveTo(80, 60); lc.lineTo(80, 100); lc.moveTo(60, 80); lc.lineTo(100, 80);
    lc.stroke();
    // La loupe passe de l'autre côté si le repère est en haut à gauche
    loupe.style.left = u < 0.35 && vv < 0.45 ? 'auto' : '8px';
    loupe.style.right = u < 0.35 && vv < 0.45 ? '8px' : 'auto';
  }
}

function stageNorm(e, el) {
  const r = el.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}

const calibCanvas = $('#calib-canvas');
let dragOffset = [0, 0];
calibCanvas.addEventListener('pointerdown', (e) => {
  if (!calibPts) return;
  const [u, v] = stageNorm(e, calibCanvas);
  const r = calibCanvas.getBoundingClientRect();
  let best = -1, bd = 48;
  calibPts.forEach(([pu, pv], i) => {
    const d = Math.hypot((pu - u) * r.width, (pv - v) * r.height);
    if (d < bd) { bd = d; best = i; }
  });
  drag = best;
  if (drag >= 0) {
    dragOffset = [calibPts[drag][0] - u, calibPts[drag][1] - v];
    calibCanvas.setPointerCapture(e.pointerId);
  }
});
calibCanvas.addEventListener('pointermove', (e) => {
  if (drag < 0) return;
  const [u, v] = stageNorm(e, calibCanvas);
  calibPts[drag] = [Math.min(1, Math.max(0, u + dragOffset[0])), Math.min(1, Math.max(0, v + dragOffset[1]))];
});
const endDrag = () => (drag = -1);
calibCanvas.addEventListener('pointerup', endDrag);
calibCanvas.addEventListener('pointercancel', endDrag);

$('#calib-reset').addEventListener('click', () => (calibPts = defaultCalib()));
$('#calib-save').addEventListener('click', () => {
  if (!calibPts || !homography(calibPts, CALIB_BOARD)) return;
  cfg.calib = calibPts.map((p) => [...p]);
  save();
  computeH();
  detector?.resetReference();
  closeCalib();
});
$('#calib-back').addEventListener('click', closeCalib);
function closeCalib() {
  cancelAnimationFrame(calibLoop);
  if (match) { show('screen-game'); renderGame(); }
  else { show('screen-setup'); renderSetup(); }
}

// ================= PARTIE =================
async function startGame() {
  const names = cfg.names.map((n, i) => n.trim() || `Joueur ${i + 1}`);
  const settings = cfg.game === 'x01'
    ? { start: cfg.start, inRule: cfg.inRule, outRule: cfg.outRule, legsBestOf: cfg.legsBestOf, setsBestOf: cfg.setsBestOf }
    : { roundLimit: cfg.roundLimit, legsBestOf: cfg.legsBestOf, setsBestOf: cfg.setsBestOf };
  match = createMatch(cfg.game, settings, names);
  history = [];
  volley = [];
  selected = -1;
  show('screen-game');
  view = cfg.useCamera ? 'camera' : 'board';
  syncView();
  renderGame();
  requestWake();
  if (cfg.useCamera) {
    try {
      await ensureCamera();
      computeH();
      if (!detector) {
        detector = new DartDetector($('#game-video'), { onDart, onTakeout, onState });
      }
      detector.setSensitivity(cfg.sensitivity);
      detector.setCalibration(H);
      detector.resetReference();
      detector.start();
      if (!H) stageMsg('Caméra non calibrée : ouvre le menu → Recalibrer la caméra.');
    } catch (e) {
      stageMsg('Caméra indisponible (' + e.message + '). Saisie au toucher sur la cible.');
      view = 'board';
      syncView();
    }
  }
  announceTurn();
}

function stageMsg(t) {
  const el = $('#stage-msg');
  el.textContent = t || '';
  el.hidden = !t;
}

const hits = () => volley.map((d) => d.hit);
const currentSim = () => simulate(match, hits());

function onDart(d) {
  if (!match || match.winner !== null) return;
  if (volley.length >= 3 || currentSim().complete) return;
  if (d.x === undefined) return;
  volley.push({ x: d.x, y: d.y, u: d.u, v: d.v, hit: scoreAt(d.x, d.y), low: d.confidence < 0.45 });
  afterChange(true);
}

function onTakeout() {
  if (!match) return;
  if (volley.length) commit();
}

const STATE_TEXT = {
  ready: ['Prêt à lancer', 'ok'],
  motion: ['Mouvement…', 'warn'],
  dart: ['Fléchette détectée', 'ok'],
  takeout: ['Retire les fléchettes', 'warn'],
  blocked: ['Vue masquée', 'bad'],
  off: ['Caméra coupée', ''],
};
function onState(s) {
  let key = s;
  if (s === 'ready' && detector?.expecting === 'takeout') key = 'takeout';
  const [t, cls] = STATE_TEXT[key] || [s, ''];
  const p = $('#det-status');
  p.textContent = t;
  p.className = 'pill ' + cls;
}

function afterChange(fromCamera) {
  const sim = currentSim();
  if (detector) detector.expecting = sim.complete && detector.dartsOnBoard > 0 ? 'takeout' : 'dart';
  if (fromCamera && sim.complete) onState('takeout');
  if (sim.complete && !cfg.useCamera) {
    // Sans caméra, la volée est validée automatiquement une fois complète
  }
  renderGame();
}

function commit() {
  if (!match || match.winner !== null) return;
  history.push({ match, darts: volley });
  const res = commitVolley(match, hits());
  match = res.match;
  volley = [];
  selected = -1;
  if (detector) detector.expecting = detector.dartsOnBoard > 0 ? 'takeout' : 'dart';
  announceVolley(res);
  renderGame();
  if (res.events.legWon) showResult(res.events);
}

function undo() {
  if (volley.length) {
    volley = [];
    selected = -1;
    afterChange();
    return;
  }
  const prev = history.pop();
  if (!prev) return;
  match = prev.match;
  volley = prev.darts;
  selected = -1;
  if (detector) detector.resetReference();
  renderGame();
}

// ----- Boutons -----
$('#btn-next').addEventListener('click', commit);
$('#btn-undo').addEventListener('click', undo);
$('#btn-miss').addEventListener('click', () => {
  const miss = { hit: hit(0, 0) };
  if (selected >= 0) volley[selected] = miss;
  else if (volley.length < 3 && !currentSim().complete) volley.push(miss);
  selected = -1;
  afterChange();
});
$('#btn-del').addEventListener('click', () => {
  if (!volley.length) return;
  volley.splice(selected >= 0 ? selected : volley.length - 1, 1);
  selected = -1;
  afterChange();
});
$('#volley').addEventListener('click', (e) => {
  const b = e.target.closest('.dart');
  if (!b || b.dataset.i === undefined) return;
  const i = +b.dataset.i;
  selected = selected === i ? -1 : i;
  renderGame();
});

/** Ajoute ou déplace une fléchette à une position en mm */
function placeDart(x, y, extra = {}) {
  const d = { x, y, hit: scoreAt(x, y), ...extra };
  if (selected >= 0 && selected < volley.length) volley[selected] = d;
  else if (volley.length < 3 && !currentSim().complete) volley.push(d);
  else return;
  selected = -1;
  afterChange();
}

$('#board-canvas').addEventListener('pointerdown', (e) => {
  const c = e.currentTarget;
  const r = c.getBoundingClientRect();
  const s = (r.width / 2) / 225;
  placeDart((e.clientX - r.left - r.width / 2) / s, (e.clientY - r.top - r.height / 2) / s);
});
$('#game-canvas').addEventListener('pointerdown', (e) => {
  if (!H) return;
  const [u, v] = stageNorm(e, e.currentTarget);
  const [x, y] = applyH(H, u, v);
  placeDart(x, y, { u, v });
});

$('#view-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  view = b.dataset.v;
  syncView();
  renderGame();
});
function syncView() {
  $$('#view-seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === view));
  // La vidéo reste rendue (sinon iOS la met en pause) : on la réduit au lieu de la masquer
  const st = $('#game-stage');
  if (view === 'camera') {
    st.removeAttribute('style');
    if (stream) st.style.aspectRatio = `${$('#game-video').videoWidth} / ${$('#game-video').videoHeight}`;
  } else {
    Object.assign(st.style, { position: 'fixed', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none', left: '0', top: '0' });
  }
  $('#board-wrap').hidden = view !== 'board';
}

// ----- Menu -----
$('#menu-btn').addEventListener('click', () => {
  $('#m-voice').textContent = 'Annonce vocale : ' + (cfg.voice ? 'oui' : 'non');
  $('#m-debug').textContent = debug ? 'Masquer la détection brute' : 'Afficher la détection brute';
  $('#menu').hidden = false;
});
$('#m-close').addEventListener('click', () => ($('#menu').hidden = true));
$('#m-stats').addEventListener('click', () => { $('#menu').hidden = true; showStats(); });
$('#m-calib').addEventListener('click', () => { $('#menu').hidden = true; openCalib(); });
$('#m-reset').addEventListener('click', () => { $('#menu').hidden = true; detector?.resetReference(); });
$('#m-debug').addEventListener('click', () => { debug = !debug; $('#menu').hidden = true; });
$('#m-voice').addEventListener('click', () => { cfg.voice = !cfg.voice; save(); $('#m-voice').textContent = 'Annonce vocale : ' + (cfg.voice ? 'oui' : 'non'); });
$('#m-quit').addEventListener('click', () => {
  $('#menu').hidden = true;
  confirmBox('Abandonner la partie ?', 'Les scores de cette partie seront perdus.', endMatch);
});

function confirmBox(title, text, onYes) {
  $('#c-title').textContent = title;
  $('#c-text').textContent = text;
  $('#confirm').hidden = false;
  $('#c-yes').onclick = () => { $('#confirm').hidden = true; onYes(); };
  $('#c-no').onclick = () => ($('#confirm').hidden = true);
}

function endMatch() {
  match = null;
  detector?.stop();
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
  show('screen-setup');
  renderSetup();
}

// ================= RENDU =================
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function matchInfo() {
  const s = match.settings;
  const parts = [];
  if (match.type === 'x01') {
    parts.push(String(s.start));
    parts.push({ single: 'Single out', double: 'Double out', master: 'Master out' }[s.outRule]);
    if (s.inRule === 'double') parts.push('Double in');
  } else {
    parts.push('Cricket cut-throat', `Tour ${match.round}${s.roundLimit ? '/' + s.roundLimit : ''}`);
  }
  if (s.setsBestOf) parts.push(`Set ${match.players.reduce((a, p) => a + p.sets, 0) + 1}`);
  parts.push(`Leg ${match.players.reduce((a, p) => a + p.legs, 0) + 1}`);
  return parts.join(' · ');
}

function renderGame() {
  if (!match) return;
  const p = match.current;
  const pl = match.players[p];
  const sim = currentSim();
  $('#match-info').textContent = matchInfo();
  $('#t-name').textContent = pl.name;
  const scoreEl = $('#t-score');
  const sub = $('#t-sub');
  scoreEl.classList.toggle('bust', !!sim.bust);
  if (match.type === 'x01') {
    scoreEl.textContent = sim.remaining;
    const left = 3 - volley.length;
    if (sim.bust) sub.textContent = 'BUST';
    else if (sim.finished) sub.textContent = 'CHECKOUT !';
    else if (!sim.opened) sub.textContent = 'Un double pour commencer';
    else if (left > 0 && sim.remaining <= 170) {
      const route = checkout(sim.remaining, left, match.settings.outRule);
      sub.innerHTML = route ? `<span class="co">${route.join(' · ')}</span>` : '';
    } else sub.textContent = '';
  } else {
    scoreEl.textContent = sim.scores[p];
    const given = sim.steps.reduce((a, s) => a + s.points, 0);
    sub.textContent = `${sim.marksHit} marque${sim.marksHit > 1 ? 's' : ''}` + (given ? ` · +${given} aux adversaires` : '');
  }

  // Volée en cours
  const vol = $('#volley');
  let html = '';
  for (let i = 0; i < 3; i++) {
    const d = volley[i];
    if (d) {
      let val = d.hit.value;
      if (match.type === 'cricket') {
        const st = sim.steps[i];
        val = st ? (st.marks ? `${st.marks} marque${st.marks > 1 ? 's' : ''}` : st.points ? `+${st.points}` : '–') : '';
      } else if (sim.steps[i]?.bust) val = 'bust';
      html += `<button class="dart${i === selected ? ' sel' : ''}${d.low ? ' low' : ''}" data-i="${i}"><span class="lbl">${esc(d.hit.label)}</span><span class="val">${esc(val)}</span></button>`;
    } else {
      html += `<div class="dart empty"><span class="lbl">·</span><span class="val">Fléchette ${i + 1}</span></div>`;
    }
  }
  const total = match.type === 'x01' ? (sim.bust ? 0 : sim.scored) : sim.marksHit;
  html += `<div class="volley-total">${total}<small>${match.type === 'x01' ? 'Volée' : 'Marques'}</small></div>`;
  vol.innerHTML = html;

  $('#btn-del').disabled = !volley.length;
  $('#btn-undo').disabled = !volley.length && !history.length;
  $('#view-hint').textContent = selected >= 0
    ? 'Touche la cible pour replacer cette fléchette, ou « Raté ».'
    : 'Touche une fléchette puis la cible pour la corriger. Toucher la cible ajoute une fléchette.';

  renderScoreboard(sim);
  renderLog();
  drawBoardView();
}

function renderScoreboard(sim) {
  const sb = $('#scoreboard');
  const sets = !!match.settings.setsBestOf;
  if (match.type === 'x01') {
    sb.innerHTML = `<div class="sb">${match.players.map((pl, i) => {
      const st = statLine(match, i);
      const rem = i === match.current ? sim.remaining : match.leg.remaining[i];
      return `<div class="sb-row${i === match.current ? ' active' : ''}">
        <div class="sb-name">${esc(pl.name)}</div><div class="sb-score">${rem}</div>
        <div class="sb-meta">${sets ? `<span>Sets <b>${pl.sets}</b></span>` : ''}<span>Legs <b>${pl.legs}</b></span><span>Moy. <b>${st.avg}</b></span><span>Fl. <b>${match.leg.darts[i]}</b></span><span>Checkout <b>${st.co}</b></span></div>
      </div>`;
    }).join('')}</div>`;
    return;
  }
  const marks = sim.marks;
  const scores = sim.scores;
  const n = match.players.length;
  const dead = (t) => marks.every((m) => m[t] >= 3);
  let h = '<div class="ck-wrap"><table class="ck"><thead><tr><th></th>';
  match.players.forEach((pl, i) => (h += `<th class="${i === match.current ? 'active' : ''}">${esc(pl.name)}</th>`));
  h += '</tr></thead><tbody>';
  for (const t of CRICKET_TARGETS) {
    h += `<tr><th class="${dead(t) ? 'dead' : ''}">${t === 25 ? 'B' : t}</th>`;
    for (let i = 0; i < n; i++) {
      const m = Math.min(3, marks[i][t]);
      h += `<td class="${i === match.current ? 'active' : ''}">${m ? `<span class="mk mk${m}" aria-label="${m} marques"></span>` : ''}</td>`;
    }
    h += '</tr>';
  }
  h += '<tr class="score"><th>Pts</th>';
  for (let i = 0; i < n; i++) h += `<td class="${i === match.current ? 'active' : ''}">${scores[i]}</td>`;
  h += '</tr>';
  h += `<tr><th class="small">Legs</th>${match.players.map((pl) => `<td class="small">${sets ? pl.sets + ' / ' : ''}${pl.legs}</td>`).join('')}</tr>`;
  h += `<tr><th class="small">MPR</th>${match.players.map((_, i) => `<td class="small">${statLine(match, i).mpr}</td>`).join('')}</tr>`;
  h += '</tbody></table></div>';
  sb.innerHTML = h;
}

function renderLog() {
  const items = match.log.slice(-12).reverse();
  $('#log').innerHTML = items.length
    ? items.map((l) => `<li><span><b>${esc(match.players[l.player].name)}</b> · ${esc(l.darts.join(' ') || '—')}</span><span>${l.bust ? 'Bust' : l.scored}</span></li>`).join('')
    : '<li>Aucune volée pour le moment.</li>';
}

function drawBoardView() {
  if (view !== 'board') return;
  const c = $('#board-canvas');
  const { w } = fitCanvas(c);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, w);
  drawBoard(ctx, w, {
    highlight: volley.map((d, i) => d.x === undefined ? null : { x: d.x, y: d.y, n: i + 1, selected: i === selected }).filter(Boolean),
  });
}

// Dessin de la vue caméra (anneaux projetés, fléchettes, détection brute)
function cameraLoop() {
  requestAnimationFrame(cameraLoop);
  if (!match || view !== 'camera' || $('#screen-game').hidden) return;
  const c = $('#game-canvas');
  const { w, h, dpr } = fitCanvas(c);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  if (debug && detector?.lastDiff) {
    const { bin, W, H: Hh } = detector.lastDiff;
    const img = new ImageData(W, Hh);
    for (let i = 0; i < bin.length; i++) if (bin[i]) { img.data[i * 4] = 255; img.data[i * 4 + 1] = 60; img.data[i * 4 + 3] = 200; }
    const tmp = document.createElement('canvas');
    tmp.width = W; tmp.height = Hh;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);
  }
  if (!cfg.calib) return;
  const Hpx = homography(CALIB_BOARD, cfg.calib.map(([u, v]) => [u * w, v * h]));
  if (!Hpx) return;
  drawOverlay(ctx, Hpx, 'rgba(58,209,255,0.35)');
  volley.forEach((d, i) => {
    if (d.x === undefined) return;
    const [x, y] = applyH(Hpx, d.x, d.y);
    ctx.beginPath();
    ctx.arc(x, y, 9 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = i === selected ? '#ffd23f' : '#3ad1ff';
    ctx.fill();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#0e1013';
    ctx.stroke();
    ctx.fillStyle = '#0e1013';
    ctx.font = `700 ${11 * dpr}px system-ui`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x, y + 0.5);
  });
}
requestAnimationFrame(cameraLoop);
window.addEventListener('resize', () => match && drawBoardView());

// ================= RÉSULTATS & STATS =================
function statsTable() {
  const pls = match.players;
  const lines = pls.map((_, i) => statLine(match, i));
  const rows = match.type === 'x01'
    ? [
      ['Moyenne (3 fl.)', 'avg'], ['Meilleure volée', 'best'], ['Checkout', (s) => `${s.co} (${s.coDetail})`],
      ['Plus haut finish', 'coHigh'], ['Meilleur leg (fl.)', 'bestLeg'], ['100+', 't100'], ['140+', 't140'], ['180', 't180'], ['Fléchettes', 'darts'],
    ]
    : [['Marques par tour', 'mpr'], ['Marques', 'marks'], ['Fléchettes', 'darts']];
  const sets = !!match.settings.setsBestOf;
  let h = `<div class="stats-scroll"><table class="stats-table"><thead><tr><th></th>${pls.map((p) => `<th>${esc(p.name)}</th>`).join('')}</tr></thead><tbody>`;
  h += `<tr><td>${sets ? 'Sets / legs' : 'Legs'}</td>${pls.map((p) => `<td>${sets ? p.sets + ' / ' : ''}${p.legs}</td>`).join('')}</tr>`;
  for (const [label, key] of rows) {
    h += `<tr><td>${label}</td>${lines.map((s) => `<td>${esc(typeof key === 'function' ? key(s) : s[key])}</td>`).join('')}</tr>`;
  }
  return h + '</tbody></table></div>';
}

let resultMode = 'leg';
function showResult(ev) {
  const name = match.players[ev.winner].name;
  resultMode = ev.matchWon ? 'match' : 'leg';
  $('#r-eyebrow').textContent = ev.matchWon ? 'Fin de partie' : ev.setWon ? 'Set terminé' : 'Leg terminé';
  $('#r-title').textContent = ev.matchWon ? `${name} remporte la partie` : ev.setWon ? `${name} gagne le set` : `${name} gagne le leg`;
  $('#r-stats').innerHTML = statsTable();
  $('#r-undo').hidden = false;
  $('#r-next').textContent = ev.matchWon ? 'Nouvelle partie' : 'Leg suivant';
  $('#result').hidden = false;
}
function showStats() {
  resultMode = 'stats';
  $('#r-eyebrow').textContent = matchInfo();
  $('#r-title').textContent = 'Statistiques';
  $('#r-stats').innerHTML = statsTable();
  $('#r-undo').hidden = true;
  $('#r-next').textContent = 'Fermer';
  $('#result').hidden = false;
}
$('#r-next').addEventListener('click', () => {
  $('#result').hidden = true;
  if (resultMode === 'match') endMatch();
  else { detector?.resetReference(); announceTurn(); }
});
$('#r-undo').addEventListener('click', () => {
  $('#result').hidden = true;
  undo();
});

// ================= VOIX =================
function speak(text) {
  if (!cfg.voice || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR';
  const v = speechSynthesis.getVoices().find((x) => x.lang?.startsWith('fr'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}

function announceVolley(res) {
  const ev = res.events;
  const name = match.players[ev.player].name;
  if (match.type === 'x01') {
    if (ev.bust) speak('Bust');
    else if (ev.legWon) speak(ev.matchWon ? `Jeu, set et match, ${name}` : ev.setWon ? `Jeu et set, ${name}` : `Jeu, ${name}`);
    else speak(ev.scored === 0 ? 'Zéro' : String(ev.scored));
  } else if (ev.legWon) {
    speak(ev.matchWon ? `Jeu, set et match, ${name}` : `Jeu, ${name}`);
  } else {
    speak(ev.marks ? `${ev.marks} marque${ev.marks > 1 ? 's' : ''}` : 'Aucune marque');
  }
  if (!ev.legWon) setTimeout(announceTurn, 900);
}

function announceTurn() {
  if (!match || match.winner !== null) return;
  const p = match.current;
  const name = match.players[p].name;
  if (match.type === 'x01') {
    const rem = match.leg.remaining[p];
    speak(rem <= 170 && checkout(rem, 3, match.settings.outRule) ? `${name}, tu as ${rem} pour finir` : `${name}, il reste ${rem}`);
  } else speak(`${name}, à toi`);
}

// ================= ÉCRAN ALLUMÉ =================
async function requestWake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && match) requestWake();
});

// Pour les tests depuis la console
window.__oche = { get match() { return match; }, placeDart, commit, scoreAt };

renderSetup();

// Mode hors ligne / installable
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
