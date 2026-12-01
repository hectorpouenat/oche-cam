// Logique des jeux : X01 (301/501/701/901) et Cricket cut-throat.
// L'état d'un match est un objet JSON pur : on peut le cloner pour annuler une volée.
import { hit } from './board.js';

export const CRICKET_TARGETS = [20, 19, 18, 17, 16, 15, 25];

const clone = (o) => JSON.parse(JSON.stringify(o));
const firstTo = (bestOf) => Math.floor(bestOf / 2) + 1;

function emptyStats() {
  return {
    points: 0, darts: 0, volleys: 0, best: 0,
    t100: 0, t140: 0, t180: 0,
    coAttempts: 0, coHits: 0, coHigh: 0, bestLeg: 0,
    marks: 0, rounds: 0,
  };
}

/**
 * settings X01 : {start, inRule: 'single'|'double', outRule: 'single'|'double'|'master', legsBestOf, setsBestOf (0 = pas de sets)}
 * settings Cricket : {legsBestOf, setsBestOf, roundLimit (0 = illimité)}
 */
export function createMatch(type, settings, names) {
  const n = names.length;
  const m = {
    type,
    settings: { ...settings },
    players: names.map((name) => ({ name, legs: 0, sets: 0, stats: emptyStats() })),
    legStarter: 0,
    setStarter: 0,
    legNumber: 1,
    current: 0,
    round: 1,
    winner: null,
    log: [],
  };
  m.leg = newLeg(m, n);
  return m;
}

function newLeg(m, n) {
  if (m.type === 'x01') {
    return {
      remaining: Array(n).fill(m.settings.start),
      opened: Array(n).fill(m.settings.inRule !== 'double'),
      darts: Array(n).fill(0),
    };
  }
  return {
    marks: Array.from({ length: n }, () => Object.fromEntries(CRICKET_TARGETS.map((t) => [t, 0]))),
    scores: Array(n).fill(0),
    darts: Array(n).fill(0),
  };
}

// ---------------- X01 ----------------

function isOneDartFinish(rem, outRule) {
  if (outRule === 'single') return rem <= 20 || rem === 25 || rem === 50 || (rem <= 60 && rem % 3 === 0) || (rem <= 40 && rem % 2 === 0);
  const dbl = (rem <= 40 && rem % 2 === 0 && rem > 0) || rem === 50;
  if (outRule === 'master') return dbl || (rem <= 60 && rem % 3 === 0 && rem > 0);
  return dbl;
}

function finishOk(d, outRule) {
  if (outRule === 'single') return true;
  if (outRule === 'master') return d.mult >= 2;
  return d.mult === 2;
}

/** Simule une volée X01 pour le joueur courant (sans modifier l'état). */
export function simulateX01(m, darts) {
  const p = m.current;
  const { outRule } = m.settings;
  let rem = m.leg.remaining[p];
  let opened = m.leg.opened[p];
  const steps = [];
  let bust = false;
  let finished = false;
  let attempts = 0;
  for (const d of darts) {
    if (finished || bust) break;
    if (isOneDartFinish(rem, outRule) && opened) attempts++;
    let counted = 0;
    if (!opened && d.mult === 2) opened = true;
    if (opened) counted = d.value;
    const next = rem - counted;
    if (next < 0 || (next === 1 && outRule !== 'single') || (next === 0 && !finishOk(d, outRule))) {
      bust = true;
      steps.push({ dart: d, counted: 0, remaining: m.leg.remaining[p], bust: true });
      break;
    }
    rem = next;
    if (rem === 0) finished = true;
    steps.push({ dart: d, counted, remaining: rem, finished });
  }
  const scored = bust ? 0 : m.leg.remaining[p] - rem;
  return {
    steps, bust, finished, attempts,
    scored,
    remaining: bust ? m.leg.remaining[p] : rem,
    opened: bust ? m.leg.opened[p] : opened,
    dartsUsed: steps.length,
    complete: bust || finished || darts.length >= 3,
  };
}

// ---------------- Cricket cut-throat ----------------

export function simulateCricket(m, darts) {
  const p = m.current;
  const marks = clone(m.leg.marks);
  const scores = [...m.leg.scores];
  const steps = [];
  let finished = false;
  let marksHit = 0;
  for (const d of darts) {
    if (finished) break;
    let effect = { dart: d, marks: 0, points: 0 };
    if (d.mult > 0 && CRICKET_TARGETS.includes(d.num)) {
      const add = Math.min(d.mult, 3 - marks[p][d.num]);
      marks[p][d.num] += add;
      const extra = d.mult - add;
      let pts = 0;
      if (extra > 0) {
        marks.forEach((mk, i) => {
          if (i !== p && mk[d.num] < 3) {
            scores[i] += extra * d.num;
            pts += extra * d.num;
          }
        });
      }
      const useful = add + (pts > 0 ? extra : 0);
      marksHit += useful;
      effect = { dart: d, marks: add, points: pts };
    }
    steps.push(effect);
    if (cricketWinner(marks, scores) === p) finished = true;
  }
  return { steps, marks, scores, finished, marksHit, dartsUsed: steps.length, complete: finished || darts.length >= 3, bust: false };
}

function cricketWinner(marks, scores) {
  for (let i = 0; i < marks.length; i++) {
    const allClosed = CRICKET_TARGETS.every((t) => marks[i][t] >= 3);
    if (allClosed && scores.every((s, j) => j === i || scores[i] <= s)) return i;
  }
  return -1;
}

// ---------------- Volée commune ----------------

export function simulate(m, darts) {
  return m.type === 'x01' ? simulateX01(m, darts) : simulateCricket(m, darts);
}

/** Valide une volée et renvoie {match, events} */
export function commitVolley(match, darts) {
  const m = clone(match);
  const p = m.current;
  const pl = m.players[p];
  const st = pl.stats;
  const sim = simulate(m, darts);
  const used = darts.slice(0, sim.dartsUsed);
  // Une volée incomplète (moins de 3 fléchettes et pas de fin) compte comme 3 fléchettes
  const dartsCount = sim.finished || sim.bust ? Math.max(used.length, 1) : 3;
  const events = { player: p, bust: sim.bust, scored: 0, legWon: false, setWon: false, matchWon: false };
  m.leg.darts[p] += dartsCount;
  st.darts += dartsCount;
  st.volleys++;

  if (m.type === 'x01') {
    m.leg.remaining[p] = sim.remaining;
    m.leg.opened[p] = sim.opened;
    st.points += sim.scored;
    st.best = Math.max(st.best, sim.scored);
    if (sim.scored === 180) st.t180++;
    else if (sim.scored >= 140) st.t140++;
    else if (sim.scored >= 100) st.t100++;
    st.coAttempts += sim.attempts;
    events.scored = sim.scored;
    events.remaining = sim.remaining;
    if (sim.finished) {
      st.coHits++;
      st.coHigh = Math.max(st.coHigh, sim.scored);
      const ld = m.leg.darts[p];
      st.bestLeg = st.bestLeg ? Math.min(st.bestLeg, ld) : ld;
    }
  } else {
    m.leg.marks = sim.marks;
    m.leg.scores = sim.scores;
    st.marks += sim.marksHit;
    st.rounds++;
    events.marks = sim.marksHit;
    events.points = sim.steps.reduce((a, s) => a + s.points, 0);
  }

  m.log.push({ player: p, leg: m.legNumber, darts: used.map((d) => d.label), scored: m.type === 'x01' ? events.scored : `${events.marks} M${events.points ? ' · +' + events.points : ''}`, bust: sim.bust });

  let legWinner = sim.finished ? p : -1;

  // Limite de tours au Cricket : quand tout le monde a joué le dernier tour, le plus petit score gagne
  const n = m.players.length;
  const nextPlayer = (p + 1) % n;
  const roundEnds = nextPlayer === m.legStarter;
  if (legWinner < 0 && m.type === 'cricket' && m.settings.roundLimit && roundEnds && m.round >= m.settings.roundLimit) {
    legWinner = lowestCricket(m);
    events.roundLimit = true;
  }

  if (legWinner >= 0) {
    endLeg(m, legWinner, events);
  } else {
    m.current = nextPlayer;
    if (roundEnds) m.round++;
  }
  return { match: m, events, sim };
}

function lowestCricket(m) {
  let best = 0;
  m.leg.scores.forEach((s, i) => {
    const bs = m.leg.scores[best];
    const closed = (k) => CRICKET_TARGETS.reduce((a, t) => a + Math.min(3, m.leg.marks[k][t]), 0);
    if (s < bs || (s === bs && closed(i) > closed(best))) best = i;
  });
  return best;
}

function endLeg(m, w, events) {
  const s = m.settings;
  const pw = m.players[w];
  pw.legs++;
  events.legWon = true;
  events.winner = w;
  const legsNeeded = firstTo(s.legsBestOf);
  if (s.setsBestOf) {
    if (pw.legs >= legsNeeded) {
      pw.sets++;
      events.setWon = true;
      m.players.forEach((p) => (p.legs = 0));
      if (pw.sets >= firstTo(s.setsBestOf)) {
        m.winner = w;
        events.matchWon = true;
        return;
      }
      m.setStarter = (m.setStarter + 1) % m.players.length;
      m.legStarter = m.setStarter;
    } else {
      m.legStarter = (m.legStarter + 1) % m.players.length;
    }
  } else {
    if (pw.legs >= legsNeeded) {
      m.winner = w;
      events.matchWon = true;
      return;
    }
    m.legStarter = (m.legStarter + 1) % m.players.length;
  }
  m.legNumber++;
  m.leg = newLeg(m, m.players.length);
  m.current = m.legStarter;
  m.round = 1;
}

// ---------------- Aide au finish ----------------

const ALL = [];
for (let n = 1; n <= 20; n++) ALL.push(hit(1, n), hit(2, n), hit(3, n));
ALL.push(hit(1, 25), hit(2, 25));

const SETUP_ORDER = [
  ...[20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10].map((n) => hit(3, n)),
  hit(1, 25),
  ...Array.from({ length: 20 }, (_, i) => hit(1, 20 - i)),
  hit(2, 25),
  ...[9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => hit(3, n)),
  ...Array.from({ length: 20 }, (_, i) => hit(2, 20 - i)),
];
const DOUBLE_PREF = [20, 16, 18, 12, 10, 8, 14, 19, 17, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2, 1];

function finalOrder(outRule) {
  const doubles = [...DOUBLE_PREF.map((n) => hit(2, n)), hit(2, 25)];
  if (outRule === 'double') return doubles;
  const triples = Array.from({ length: 20 }, (_, i) => hit(3, 20 - i));
  if (outRule === 'master') return [...doubles, ...triples];
  return [...doubles, ...triples, ...Array.from({ length: 20 }, (_, i) => hit(1, 20 - i)), hit(1, 25)];
}

const coCache = new Map();
/** Meilleur chemin de finish, ou null. */
export function checkout(rem, dartsLeft, outRule) {
  const key = `${rem}|${dartsLeft}|${outRule}`;
  if (coCache.has(key)) return coCache.get(key);
  const finals = new Map();
  finalOrder(outRule).forEach((d, i) => { if (!finals.has(d.value)) finals.set(d.value, [d, i]); });
  let best = null;
  const consider = (route, cost) => { if (!best || cost < best.cost) best = { route, cost }; };
  const f1 = finals.get(rem);
  if (f1) consider([f1[0]], f1[1] * 5);
  if (!best && dartsLeft >= 2) {
    SETUP_ORDER.forEach((a, ia) => {
      const f = finals.get(rem - a.value);
      if (f) consider([a, f[0]], 1000 + ia + f[1] * 5);
    });
  }
  if (!best && dartsLeft >= 3) {
    SETUP_ORDER.forEach((a, ia) => {
      SETUP_ORDER.forEach((b, ib) => {
        const f = finals.get(rem - a.value - b.value);
        if (f) consider([a, b, f[0]], 2000 + ia + ib + f[1] * 5);
      });
    });
  }
  const res = best ? best.route.map((d) => d.label) : null;
  coCache.set(key, res);
  return res;
}

// ---------------- Affichage des stats ----------------

export function statLine(m, i) {
  const st = m.players[i].stats;
  if (m.type === 'x01') {
    return {
      avg: st.darts ? ((st.points / st.darts) * 3).toFixed(1) : '–',
      best: st.best || '–',
      co: st.coAttempts ? `${Math.round((st.coHits / st.coAttempts) * 100)}%` : '–',
      coDetail: `${st.coHits}/${st.coAttempts}`,
      coHigh: st.coHigh || '–',
      t100: st.t100, t140: st.t140, t180: st.t180,
      bestLeg: st.bestLeg || '–',
      darts: st.darts,
    };
  }
  return {
    mpr: st.rounds ? (st.marks / st.rounds).toFixed(2) : '–',
    marks: st.marks,
    darts: st.darts,
  };
}

export const RULES_TEXT = { firstTo };
