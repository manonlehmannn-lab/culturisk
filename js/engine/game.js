// Moteur de partie : état sérialisable + transitions pures (dispatch).
//
// Déroulement d'un tour :
//   choose  → l'équipe active choisit un thème (prochain niveau disponible) ou passe la main ;
//   ask     → elle répond ; la solution n'est jamais montrée à ce stade
//             (chrono facultatif, géré par l'interface) ;
//   arbitrage → réponse douteuse : les deux équipes tranchent, décision enregistrée d'abord ;
//   ask (interception) → en cas d'erreur, l'adversaire répond gratuitement pour le double des points ;
//   reveal  → question résolue : réponse + « Le saviez-vous ? » ; une réponse refusée pour une faute
//             d'orthographe peut encore y être contestée et validée de force ;
//   turnEnd → résumé du tour, puis la main passe à l'autre équipe.

import { CATEGORY_IDS, CLASSIQUES, MIN_CATEGORIES, LEVELS, pointsFor } from './categories.js';
import { validate } from './validation.js';

// 2 : thèmes choisis par partie (state.categories)
// 3 : thèmes par tour limités (maxThemes), chrono (timer), contestations
export const SCHEMA = 3;

// Nombre de thèmes différents qu'une équipe peut jouer pendant un même tour (0 = illimité).
export const DEFAULT_MAX_THEMES = 3;

const clone = (o) => JSON.parse(JSON.stringify(o));
const other = (team) => 1 - team;

// ------------------------------------------------------------------ création

// Historique des questions déjà posées : { games, ids: { <id>: { n: fois posée, g: partie de la dernière fois } } }.
// Accepte aussi l'ancien format (simple liste d'identifiants).
export function normalizeSeen(seen) {
  if (Array.isArray(seen)) return { games: 1, ids: Object.fromEntries(seen.map((id) => [id, { n: 1, g: 0 }])) };
  if (seen && typeof seen === 'object' && seen.ids) return { games: seen.games | 0, ids: seen.ids };
  return { games: 0, ids: {} };
}

// Poids d'une question au tirage : 1 si jamais posée ; sinon nettement plus faible, d'autant plus
// qu'elle a été posée souvent et récemment (elle retrouve peu à peu sa chance au fil des parties).
export function drawWeight(info, games) {
  if (!info) return 1;
  const ago = Math.max(0, games - (info.g | 0));
  const recency = Math.min(1, (ago + 1) / 10);
  return (0.15 * recency) / Math.max(1, info.n | 0);
}

function weightedPick(ids, weightOf, rng) {
  const weights = ids.map(weightOf);
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < ids.length; i++) {
    r -= weights[i];
    if (r < 0) return ids[i];
  }
  return ids[ids.length - 1];
}

// Tire une question par thème et par niveau ; les questions déjà vues ont moins de chances de revenir.
function drawQuestions(bank, categories, seen, rng) {
  const { games, ids: info } = normalizeSeen(seen);
  const draw = {};
  for (const cat of categories) {
    draw[cat] = bank.grid[cat].map((ids) => (ids.length ? weightedPick(ids, (id) => drawWeight(info[id], games), rng) : null));
  }
  return draw;
}

export function createGame(config, bank, { seen = null, rng = Math.random, now = Date.now() } = {}) {
  const names = (config.teams || []).map((t, i) => String(t || '').trim() || `Équipe ${i + 1}`);
  if (names.length !== 2) throw new Error('Il faut deux équipes.');
  const starter = config.starter === 1 ? 1 : 0;
  // Thèmes de la partie, dans l'ordre officiel ; les 10 classiques par défaut.
  const wanted = new Set(config.categories || CLASSIQUES);
  const categories = CATEGORY_IDS.filter((cat) => wanted.has(cat) && bank.grid[cat].some((ids) => ids.length));
  if (categories.length < MIN_CATEGORIES) throw new Error(`Choisissez au moins ${MIN_CATEGORIES} thèmes.`);
  const board = {};
  for (const cat of categories) board[cat] = [];
  return {
    schema: SCHEMA,
    id: `p${now.toString(36)}`,
    createdAt: now,
    teams: names.map((name) => ({ name, score: 0 })),
    manches: Math.max(0, config.manches | 0), // 0 = jusqu'à épuisement du plateau
    maxThemes: config.maxThemes == null ? DEFAULT_MAX_THEMES : Math.max(0, config.maxThemes | 0), // 0 = illimité
    timer: Math.max(0, config.timer | 0), // secondes par question, 0 = sans chrono
    manche: 1,
    starter,
    active: starter,
    categories,
    board,
    draw: drawQuestions(bank, categories, seen, rng),
    turn: freshTurn(starter),
    step: { kind: 'choose' },
    history: [],
    arbitrages: [],
    contestations: [],
  };
}

// Reprise d'une partie sauvegardée par une version précédente de l'application.
export function upgrade(state) {
  if (!state || !state.step) return null;
  let s = state;
  if (s.schema === 1) s = { ...s, schema: 2, categories: CLASSIQUES.slice() };
  // Les parties commencées avant la limite de thèmes la gardent illimitée, sans chrono.
  if (s.schema === 2) s = { ...s, schema: 3, maxThemes: 0, timer: 0, contestations: [] };
  return s.schema === SCHEMA && Array.isArray(s.categories) ? s : null;
}

function freshTurn(team) {
  return { team, current: null, left: [], log: [] };
}

// ------------------------------------------------------------------ lecture

export const nextLevel = (state, cat) => state.board[cat].length + 1;
export const exhausted = (state, cat) => nextLevel(state, cat) > LEVELS || !state.draw[cat][nextLevel(state, cat) - 1];
export const boardDone = (state) => state.categories.every((cat) => exhausted(state, cat));

// Thèmes déjà ouverts par l'équipe active pendant ce tour.
export const themesUsed = (state) => state.turn.left.length + (state.turn.current ? 1 : 0);

// Thèmes qu'elle peut encore ouvrir ce tour (Infinity si illimité).
export const themesLeft = (state) => (state.maxThemes ? Math.max(0, state.maxThemes - themesUsed(state)) : Infinity);

// Thèmes jouables par l'équipe active : ni épuisés, ni quittés pendant ce tour ; une fois la limite
// de thèmes atteinte, seul le thème en cours reste jouable.
export function available(state) {
  const open = state.categories.filter((cat) => !exhausted(state, cat) && !state.turn.left.includes(cat));
  if (themesLeft(state) === 0) return open.filter((cat) => cat === state.turn.current);
  return open;
}

export const questionOf = (state, bank) => (state.step.qid ? bank.byId.get(state.step.qid) : null);

// Clé unique d'étape (brouillons, animations).
export function stepKey(state) {
  const s = state.step;
  return [s.kind, s.cat || '', s.level || '', s.team == null ? '' : s.team, s.steal ? 'v' : '', state.history.length].join(':');
}

// ------------------------------------------------------------------ transitions

export function dispatch(state, action, bank) {
  const s = clone(state);
  const step = s.step;
  switch (action.type) {
    case 'pick': {
      if (step.kind !== 'choose') throw new Error("Ce n'est pas le moment de choisir un thème.");
      const cat = action.cat;
      if (!available(s).includes(cat)) throw new Error('Ce thème est indisponible pour ce tour.');
      if (s.turn.current && s.turn.current !== cat) s.turn.left.push(s.turn.current);
      s.turn.current = cat;
      const level = nextLevel(s, cat);
      s.step = { kind: 'ask', cat, level, qid: s.draw[cat][level - 1], team: s.active, steal: false, missed: null, precise: false };
      return s;
    }

    case 'endTurn': {
      if (step.kind !== 'choose') throw new Error("Impossible de passer la main maintenant.");
      if (!s.turn.log.length) throw new Error('Répondez au moins à une question avant de passer la main.');
      s.step = { kind: 'turnEnd', team: s.active, reason: 'passe' };
      return s;
    }

    case 'answer':
    case 'pass': {
      if (step.kind !== 'ask') throw new Error("Aucune question en cours.");
      const q = bank.byId.get(step.qid);
      const text = action.type === 'pass' ? '' : String(action.text || '');
      if (action.type === 'answer' && !text.trim()) throw new Error('Saisissez une réponse.');
      const res = action.type === 'pass' ? { verdict: 'incorrect', raison: 'passe' } : validate(q, text, bank.ctx);
      if (res.verdict === 'imprecis' && !step.precise) {
        s.step = { ...step, precise: true, lastInput: text };
        return s;
      }
      if (res.verdict === 'douteux') {
        s.step = { kind: 'arbitrage', cat: step.cat, level: step.level, qid: step.qid, team: step.team, steal: step.steal, missed: step.missed, saisie: text, raison: res.raison };
        return s;
      }
      return resolve(s, res.verdict === 'correct', text);
    }

    case 'arbitrate': {
      if (step.kind !== 'arbitrage') throw new Error('Aucun arbitrage en cours.');
      const votes = action.votes;
      if (!Array.isArray(votes) || votes.length !== 2 || votes.some((v) => typeof v !== 'boolean')) {
        throw new Error('Les deux équipes doivent se prononcer.');
      }
      // Acceptée seulement si les deux équipes l'acceptent ; la décision est enregistrée avant les points.
      const accepted = votes[0] && votes[1];
      s.arbitrages.push({ qid: step.qid, team: step.team, steal: step.steal, saisie: step.saisie, raison: step.raison, votes, accepted });
      s.step = { kind: 'ask', cat: step.cat, level: step.level, qid: step.qid, team: step.team, steal: step.steal, missed: step.missed };
      return resolve(s, accepted, step.saisie);
    }

    case 'continue': {
      if (step.kind === 'reveal') {
        if (boardDone(s)) {
          s.step = { kind: 'over', reason: 'plateau' };
          return s;
        }
        if (step.outcome === 'correct') {
          s.step = available(s).length ? { kind: 'choose' } : { kind: 'turnEnd', team: s.active, reason: 'bloque' };
        } else {
          s.step = { kind: 'turnEnd', team: s.active, reason: step.outcome === 'vol' ? 'vol' : 'rate' };
        }
        return s;
      }
      if (step.kind === 'turnEnd') {
        const next = other(s.active);
        if (next === s.starter) {
          if (s.manches && s.manche >= s.manches) {
            s.step = { kind: 'over', reason: 'manches' };
            return s;
          }
          s.manche += 1;
        }
        s.active = next;
        s.turn = freshTurn(next);
        s.step = { kind: 'choose' };
        return s;
      }
      throw new Error('Rien à continuer.');
    }

    case 'contest': {
      // Une réponse refusée (faute d'orthographe, arbitrage trop sévère…) est validée de force,
      // une fois la solution révélée. Une seule contestation par question.
      if (step.kind !== 'reveal') throw new Error('Rien à contester.');
      if (step.contested) throw new Error('Cette question a déjà été contestée.');
      const target = contestable(s).find((c) => c.who === action.who);
      if (!target) throw new Error('Cette réponse ne peut pas être contestée.');
      const base = pointsFor(step.level);
      const points = target.who === 'first' ? base : base * 2;
      const outcome = target.who === 'first' ? 'correct' : 'vol';
      if (step.winner != null) s.teams[step.winner].score -= step.points;
      s.teams[target.team].score += points;
      const last = (list) => list[list.length - 1];
      Object.assign(last(s.board[step.cat]), { winner: target.team, steal: outcome === 'vol' });
      Object.assign(last(s.turn.log), { outcome, team: target.team, points });
      Object.assign(last(s.history), { outcome, winner: target.team, points });
      s.contestations.push({ qid: step.qid, team: target.team, saisie: target.saisie, avant: step.outcome });
      s.step = { ...step, outcome, winner: target.team, points, saisie: target.saisie, contested: true };
      if (outcome === 'correct') delete s.step.missed;
      return s;
    }

    case 'finish': {
      s.step = { kind: 'over', reason: 'manuel' };
      return s;
    }

    default:
      throw new Error(`Action inconnue : ${action.type}`);
  }
}

// Applique le verdict définitif d'une réponse (après validation automatique ou arbitrage).
function resolve(s, correct, text) {
  const step = s.step;
  const base = pointsFor(step.level);
  const entry = { cat: step.cat, level: step.level, qid: step.qid };

  if (!step.steal) {
    if (correct) {
      s.teams[step.team].score += base;
      s.board[step.cat].push({ ...entry, winner: step.team, steal: false });
      s.turn.log.push({ ...entry, outcome: 'correct', team: step.team, points: base });
      s.history.push({ ...entry, by: step.team, outcome: 'correct', winner: step.team, points: base });
      s.step = { kind: 'reveal', ...entry, outcome: 'correct', winner: step.team, points: base, saisie: text };
      return s;
    }
    // Raté : droit de réponse gratuit pour l'adversaire, sans rien révéler.
    s.step = { kind: 'ask', ...entry, team: other(step.team), steal: true, missed: text, precise: false };
    return s;
  }

  const by = other(step.team);
  if (correct) {
    const pts = base * 2;
    s.teams[step.team].score += pts;
    s.board[step.cat].push({ ...entry, winner: step.team, steal: true });
    s.turn.log.push({ ...entry, outcome: 'vol', team: step.team, points: pts });
    s.history.push({ ...entry, by, outcome: 'vol', winner: step.team, points: pts });
    s.step = { kind: 'reveal', ...entry, outcome: 'vol', winner: step.team, points: pts, saisie: text, missed: step.missed, first: by, stealer: step.team };
    return s;
  }
  s.board[step.cat].push({ ...entry, winner: null, steal: false });
  s.turn.log.push({ ...entry, outcome: 'perdu', team: null, points: 0 });
  s.history.push({ ...entry, by, outcome: 'perdu', winner: null, points: 0 });
  s.step = { kind: 'reveal', ...entry, outcome: 'perdu', winner: null, points: 0, saisie: text, missed: step.missed, first: by, stealer: step.team };
  return s;
}

// Réponses refusées qu'on peut encore faire valider de force sur l'écran de révélation :
// celle de l'équipe qui a répondu en premier, et celle de l'interception si elle a aussi échoué.
// (Une question passée, sans réponse saisie, ne se conteste pas.)
export function contestable(state) {
  const st = state.step;
  if (st.kind !== 'reveal' || st.contested || st.outcome === 'correct' || st.first == null) return [];
  const out = [];
  if (st.missed && String(st.missed).trim()) out.push({ who: 'first', team: st.first, saisie: st.missed });
  if (st.outcome === 'perdu' && st.saisie && String(st.saisie).trim()) out.push({ who: 'steal', team: st.stealer, saisie: st.saisie });
  return out;
}

// ------------------------------------------------------------------ bilans

export function standings(state) {
  const [a, b] = state.teams.map((t) => t.score);
  return { winner: a === b ? null : a > b ? 0 : 1, scores: [a, b] };
}

// Récapitulatif de fin de partie : points par thème et par équipe, interceptions, plus haut niveau réussi.
export function recap(state) {
  const perCat = {};
  for (const cat of state.categories) perCat[cat] = { points: [0, 0], played: state.board[cat].length };
  const steals = [0, 0];
  const best = [null, null];
  for (const h of state.history) {
    if (h.winner == null) continue;
    perCat[h.cat].points[h.winner] += h.points;
    if (h.outcome === 'vol') steals[h.winner] += 1;
    const b = best[h.winner];
    if (!b || h.level > b.level) best[h.winner] = { cat: h.cat, level: h.level };
  }
  const favorite = [0, 1].map((t) => {
    let top = null;
    for (const cat of state.categories) {
      const p = perCat[cat].points[t];
      if (p > 0 && (!top || p > top.points)) top = { cat, points: p };
    }
    return top;
  });
  return { perCat, steals, best, favorite, played: state.history.length, contests: (state.contestations || []).length };
}
