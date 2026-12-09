// Déroulement d'une partie : tours, interception, arbitrage, verrouillage des thèmes, fin de partie.

import { test, eq, ok, throws } from './harness.js';
import { createGame, dispatch, available, recap, boardDone, upgrade, SCHEMA, contestable, themesLeft, drawWeight, normalizeSeen } from '../js/engine/game.js';
import { indexBank } from '../js/engine/bank.js';
import { CATEGORY_IDS, CLASSIQUES } from '../js/engine/categories.js';

// Banque factice : une question par thème et par niveau, réponse « Réponse <thème> numéro <niveau> ».
// `override(q)` permet de remplacer certaines questions.
function fakeBank(override = (q) => q) {
  const files = CATEGORY_IDS.map((cat) => ({
    categorie: cat,
    questions: Array.from({ length: 10 }, (_, i) =>
      override({
        id: `${cat}-${i + 1}`,
        categorie: cat,
        niveau: i + 1,
        question: `Question ${cat} ${i + 1} ?`,
        reponse: `Réponse ${cat} numéro ${i + 1}`,
        variantes: [],
        validation: { type: 'texte' },
        explication: '…',
      }),
    ),
  }));
  return indexBank(files);
}

const bank = fakeBank();
const good = (cat, level) => `Réponse ${cat} numéro ${level}`;
const newGame = (manches = 2) => createGame({ teams: ['Les Hiboux', 'Les Renards'], manches }, bank, { rng: () => 0, now: 1 });
const act = (g, a) => dispatch(g, a, bank);

test('Création : scores nuls, plateau vierge, équipe 1 commence', () => {
  const g = newGame();
  eq(g.teams.map((t) => t.score), [0, 0]);
  eq(g.active, 0);
  eq(g.step.kind, 'choose');
  eq(available(g).length, 10);
});

test('Bonne réponse : points du niveau, révélation, le tour continue', () => {
  let g = act(newGame(), { type: 'pick', cat: 'sport' });
  eq(g.step.kind, 'ask');
  eq(g.step.level, 1);
  g = act(g, { type: 'answer', text: good('sport', 1) });
  eq(g.step.kind, 'reveal');
  eq(g.step.outcome, 'correct');
  eq(g.teams[0].score, 10);
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'choose');
  eq(g.active, 0);
  g = act(g, { type: 'pick', cat: 'sport' });
  eq(g.step.level, 2);
});

test('Changer de thème verrouille le précédent pour le reste du tour seulement', () => {
  let g = act(newGame(), { type: 'pick', cat: 'sport' });
  g = act(act(g, { type: 'answer', text: good('sport', 1) }), { type: 'continue' });
  g = act(g, { type: 'pick', cat: 'musique' });
  ok(g.turn.left.includes('sport'), 'sport verrouillé');
  g = act(act(g, { type: 'answer', text: good('musique', 1) }), { type: 'continue' });
  ok(!available(g).includes('sport'), 'sport indisponible');
  throws(() => act(g, { type: 'pick', cat: 'sport' }));
  g = act(g, { type: 'endTurn' });
  g = act(g, { type: 'continue' });
  eq(g.active, 1);
  ok(available(g).includes('sport'), "sport de nouveau disponible pour l'autre équipe");
});

test('Erreur : interception gratuite, rien n’est révélé, double des points', () => {
  let g = act(newGame(), { type: 'pick', cat: 'histoire' });
  g = act(g, { type: 'answer', text: 'nimporte quoi du tout' });
  eq(g.step.kind, 'ask');
  ok(g.step.steal, 'interception');
  eq(g.step.team, 1);
  eq(g.board.histoire.length, 0, 'question pas encore consommée');
  g = act(g, { type: 'answer', text: good('histoire', 1) });
  eq(g.step.kind, 'reveal');
  eq(g.step.outcome, 'vol');
  eq(g.teams[1].score, 20);
  eq(g.board.histoire.length, 1);
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'turnEnd');
  g = act(g, { type: 'continue' });
  eq(g.active, 1);
  eq(g.step.kind, 'choose');
});

test('Interception ratée : personne ne marque, question consommée', () => {
  let g = act(newGame(), { type: 'pick', cat: 'art' });
  g = act(g, { type: 'pass' });
  g = act(g, { type: 'pass' });
  eq(g.step.kind, 'reveal');
  eq(g.step.outcome, 'perdu');
  eq(g.teams.map((t) => t.score), [0, 0]);
  eq(g.board.art.length, 1);
});

test('Arbitrage : décision des deux équipes enregistrée avant les points', () => {
  let g = act(newGame(), { type: 'pick', cat: 'cinema' });
  g = act(g, { type: 'answer', text: `c'est ${good('cinema', 1)} voilà` });
  eq(g.step.kind, 'arbitrage');
  eq(g.teams[0].score, 0);
  throws(() => act(g, { type: 'arbitrate', votes: [true] }));
  const accepted = act(g, { type: 'arbitrate', votes: [true, true] });
  eq(accepted.arbitrages.length, 1);
  eq(accepted.step.outcome, 'correct');
  eq(accepted.teams[0].score, 10);
  const refused = act(g, { type: 'arbitrate', votes: [true, false] });
  eq(refused.arbitrages[0].accepted, false);
  eq(refused.step.kind, 'ask');
  ok(refused.step.steal, 'désaccord = réponse refusée, interception');
});

test('Passer la main exige au moins une question jouée', () => {
  const g = newGame();
  throws(() => act(g, { type: 'endTurn' }));
});

test('Fin de partie après le nombre de manches choisi', () => {
  let g = newGame(1);
  g = act(act(g, { type: 'pick', cat: 'sport' }), { type: 'answer', text: good('sport', 1) });
  g = act(act(g, { type: 'continue' }), { type: 'endTurn' });
  g = act(g, { type: 'continue' });
  eq(g.active, 1);
  g = act(act(g, { type: 'pick', cat: 'sport' }), { type: 'answer', text: good('sport', 2) });
  g = act(act(g, { type: 'continue' }), { type: 'endTurn' });
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'over');
  eq(g.teams.map((t) => t.score), [10, 20]);
});

test('Plateau épuisé : la partie se termine', () => {
  let g = newGame(0);
  for (const cat of g.categories) {
    for (let level = 1; level <= 10; level++) {
      if (g.step.kind === 'turnEnd') g = act(g, { type: 'continue' });
      g = act(g, { type: 'pick', cat });
      g = act(g, { type: 'answer', text: good(cat, level) });
      if (boardDone(g)) break;
      g = act(g, { type: 'continue' });
      if (g.step.kind === 'choose' && level === 10) {
        g = act(g, { type: 'endTurn' });
      }
    }
  }
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'over');
  const r = recap(g);
  eq(r.played, 100);
});

test('Nom ambigu : une seule demande de précision, puis refus', () => {
  const b = fakeBank((q) => (q.id === 'sciences-1' ? { ...q, reponse: 'Marie Curie', validation: { type: 'personne', nomSeul: false } } : q));
  let g = createGame({ teams: ['A', 'B'], manches: 0 }, b, { rng: () => 0 });
  g = dispatch(g, { type: 'pick', cat: 'sciences' }, b);
  g = dispatch(g, { type: 'answer', text: 'Curie' }, b);
  eq(g.step.kind, 'ask');
  ok(g.step.precise, 'précision demandée');
  g = dispatch(g, { type: 'answer', text: 'Curie' }, b);
  ok(g.step.steal, 'refusée au second essai');
});

test('Thèmes choisis : seuls ceux-là sont sur le tableau', () => {
  const chosen = ['sport', 'animaux', 'jeux', 'marques'];
  let g = createGame({ teams: ['A', 'B'], manches: 0, categories: ['marques', 'sport', 'jeux', 'animaux'] }, bank, { rng: () => 0 });
  eq(g.categories, chosen, 'ordre officiel conservé');
  eq(available(g), chosen);
  eq(Object.keys(g.board), chosen);
  throws(() => act(g, { type: 'pick', cat: 'histoire' }));
  g = act(act(g, { type: 'pick', cat: 'jeux' }), { type: 'answer', text: good('jeux', 1) });
  eq(Object.keys(recap(g).perCat), chosen);
  eq(recap(g).perCat.jeux.points, [10, 0]);
});

test('Par défaut : les 10 thèmes classiques', () => {
  eq(newGame().categories, CLASSIQUES);
});

test('Moins de 3 thèmes : partie refusée', () => {
  throws(() => createGame({ teams: ['A', 'B'], categories: ['sport', 'art'] }, bank));
  throws(() => createGame({ teams: ['A', 'B'], categories: ['sport', 'inconnu', 'art'] }, bank));
});

test('Une partie sauvegardée par une version précédente reprend (10 classiques, thèmes illimités)', () => {
  const old = { ...newGame(), schema: 1 };
  delete old.categories;
  delete old.maxThemes;
  const g = upgrade(old);
  eq(g.schema, SCHEMA);
  eq(g.categories, CLASSIQUES);
  eq(available(g).length, 10);
  eq(g.maxThemes, 0);
  eq(g.timer, 0);
  const v2 = { ...newGame(), schema: 2 };
  delete v2.maxThemes;
  delete v2.contestations;
  eq(upgrade(v2).maxThemes, 0);
  eq(upgrade(v2).contestations, []);
  eq(upgrade({ schema: 99, step: { kind: 'choose' } }), null);
});

// Joue une bonne réponse dans `cat` et revient au choix du thème.
const win = (g, cat) => act(act(act(g, { type: 'pick', cat }), { type: 'answer', text: good(cat, g.board[cat].length + 1) }), { type: 'continue' });

test('Thèmes par tour : 3 au maximum par défaut, puis seul le thème en cours reste jouable', () => {
  let g = newGame();
  eq(g.maxThemes, 3);
  eq(themesLeft(g), 3);
  g = win(g, 'sport');
  g = win(g, 'musique');
  eq(themesLeft(g), 1);
  g = win(g, 'art');
  eq(themesLeft(g), 0);
  eq(available(g), ['art'], 'seul le thème en cours');
  throws(() => act(g, { type: 'pick', cat: 'histoire' }));
  g = win(g, 'art');
  eq(g.board.art.length, 2, 'on peut toujours monter dans le thème en cours');
  g = act(act(g, { type: 'endTurn' }), { type: 'continue' });
  eq(g.active, 1);
  eq(themesLeft(g), 3, 'compteur remis à zéro au tour suivant');
  eq(available(g).length, 10);
});

test('Thèmes par tour : limite réglable, 0 = illimité', () => {
  let g = createGame({ teams: ['A', 'B'], manches: 0, maxThemes: 1 }, bank, { rng: () => 0 });
  g = win(g, 'sport');
  eq(available(g), ['sport']);
  let u = createGame({ teams: ['A', 'B'], manches: 0, maxThemes: 0 }, bank, { rng: () => 0 });
  for (const cat of ['sport', 'musique', 'art', 'histoire', 'cinema']) u = win(u, cat);
  eq(available(u).length, 6, 'seuls les thèmes quittés sont verrouillés');
});

test('Limite atteinte et thème en cours épuisé : le tour se termine', () => {
  let g = createGame({ teams: ['A', 'B'], manches: 0, maxThemes: 1 }, bank, { rng: () => 0 });
  for (let i = 0; i < 9; i++) g = win(g, 'sport');
  g = act(act(g, { type: 'pick', cat: 'sport' }), { type: 'answer', text: good('sport', 10) });
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'turnEnd');
  eq(g.step.reason, 'bloque');
});

test('Contestation après interception : les points sont rendus et l’équipe garde la main', () => {
  let g = act(newGame(), { type: 'pick', cat: 'histoire' });
  g = act(g, { type: 'answer', text: 'Réponze histoire numérot 1' });
  ok(g.step.steal, 'réponse refusée');
  g = act(g, { type: 'answer', text: good('histoire', 1) });
  eq(g.step.outcome, 'vol');
  eq(g.teams.map((t) => t.score), [0, 20]);
  eq(contestable(g).map((c) => c.who), ['first']);
  g = act(g, { type: 'contest', who: 'first' });
  eq(g.step.outcome, 'correct');
  ok(g.step.contested, 'marquée contestée');
  eq(g.teams.map((t) => t.score), [10, 0]);
  eq(g.board.histoire[0].winner, 0);
  eq(g.turn.log[0], { cat: 'histoire', level: 1, qid: 'histoire-1', outcome: 'correct', team: 0, points: 10 });
  eq(recap(g).contests, 1);
  eq(recap(g).steals, [0, 0]);
  throws(() => act(g, { type: 'contest', who: 'first' }), 'une seule contestation');
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'choose');
  eq(g.active, 0);
});

test('Contestation quand personne ne marque : réponse de l’interception validée au double', () => {
  let g = act(newGame(), { type: 'pick', cat: 'art' });
  g = act(g, { type: 'pass' });
  g = act(g, { type: 'answer', text: 'Raiponse art numero un' });
  eq(g.step.outcome, 'perdu');
  eq(contestable(g).map((c) => c.who), ['steal'], 'une question passée ne se conteste pas');
  throws(() => act(g, { type: 'contest', who: 'first' }));
  g = act(g, { type: 'contest', who: 'steal' });
  eq(g.step.outcome, 'vol');
  eq(g.teams.map((t) => t.score), [0, 20]);
  g = act(g, { type: 'continue' });
  eq(g.step.kind, 'turnEnd');
});

test('Rien à contester après une bonne réponse', () => {
  const g = act(act(newGame(), { type: 'pick', cat: 'sport' }), { type: 'answer', text: good('sport', 1) });
  eq(contestable(g), []);
  throws(() => act(g, { type: 'contest', who: 'first' }));
});

test('Questions déjà vues : nettement moins de chances d’être tirées', () => {
  eq(drawWeight(undefined, 5), 1);
  ok(drawWeight({ n: 1, g: 5 }, 5) < drawWeight({ n: 1, g: 0 }, 5), 'récente < ancienne');
  ok(drawWeight({ n: 3, g: 0 }, 20) < drawWeight({ n: 1, g: 0 }, 20), 'souvent posée < posée une fois');
  ok(drawWeight({ n: 1, g: 0 }, 100) <= 0.15, 'toujours moins probable qu’une inédite');
  eq(normalizeSeen(['a', 'b']).ids.a, { n: 1, g: 0 }, 'ancien format converti');
  // Deux questions au niveau 1 de sport : la déjà vue ne sort que si le hasard tombe dans sa petite part.
  const files = CATEGORY_IDS.map((cat) => ({
    categorie: cat,
    questions: Array.from({ length: 10 }, (_, i) => ({ id: `${cat}-${i + 1}`, categorie: cat, niveau: i + 1, question: '?', reponse: `R ${cat} ${i}`, variantes: [], validation: {}, explication: '' })).concat(
      cat === 'sport' ? [{ id: 'sport-1b', categorie: 'sport', niveau: 1, question: '?', reponse: 'R sport bis', variantes: [], validation: {}, explication: '' }] : [],
    ),
  }));
  const b2 = indexBank(files);
  const seen = { games: 3, ids: { 'sport-1': { n: 1, g: 3 } } };
  const pick = (r) => createGame({ teams: ['A', 'B'] }, b2, { seen, rng: () => r }).draw.sport[0];
  eq(pick(0), 'sport-1');
  eq(pick(0.05), 'sport-1b');
  eq(pick(0.5), 'sport-1b');
  let hits = 0;
  for (let i = 0; i < 1000; i++) if (pick(i / 1000) === 'sport-1') hits++;
  ok(hits < 30, `déjà vue tirée ${hits} fois sur 1000`);
});
