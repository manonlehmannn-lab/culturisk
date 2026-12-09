// Sauvegarde locale (localStorage de l'iPhone). Aucune donnée ne quitte l'appareil.

import { upgrade, normalizeSeen } from './engine/game.js';

const KEYS = {
  game: 'culturisk.game.v1',
  settings: 'culturisk.settings.v1',
  seen: 'culturisk.seen.v1',
  undo: 'culturisk.undo.v1',
  lastSetup: 'culturisk.lastSetup.v1',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function write(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    return false;
  }
}

export function loadGame() {
  const g = read(KEYS.game, null);
  if (!g || !g.teams) return null;
  return upgrade(g);
}
export const saveGame = (state) => write(KEYS.game, state);
export const clearGame = () => {
  write(KEYS.undo, null);
  return write(KEYS.game, null);
};

// États précédents de la partie en cours, pour revenir en arrière après une erreur de manipulation.
export const loadUndo = () => {
  const list = read(KEYS.undo, []);
  return Array.isArray(list) ? list.map(upgrade).filter(Boolean) : [];
};
export const saveUndo = (list) => write(KEYS.undo, list);

export const DEFAULT_SETTINGS = {
  sound: true,
  haptics: true,
  reduceMotion: false,
};
export const loadSettings = () => ({ ...DEFAULT_SETTINGS, ...read(KEYS.settings, {}) });
export const saveSettings = (s) => write(KEYS.settings, s);

// Questions déjà posées lors des parties précédentes (combien de fois, et lors de quelle partie),
// pour qu'elles aient moins de chances de retomber. Ancien format (liste d'identifiants) converti.
export const loadSeen = () => normalizeSeen(read(KEYS.seen, null));

// À chaque nouvelle partie : le compteur de parties avance (les questions anciennes regagnent des chances).
export function noteNewGame() {
  const seen = loadSeen();
  seen.games += 1;
  write(KEYS.seen, seen);
}

export function markSeen(id) {
  const seen = loadSeen();
  const prev = seen.ids[id];
  seen.ids[id] = { n: (prev ? prev.n : 0) + 1, g: seen.games };
  // On garde au plus 5 000 questions, en oubliant les plus anciennes.
  const keys = Object.keys(seen.ids);
  if (keys.length > 5000) {
    keys.sort((a, b) => seen.ids[a].g - seen.ids[b].g).slice(0, keys.length - 5000).forEach((k) => delete seen.ids[k]);
  }
  write(KEYS.seen, seen);
}
export const clearSeen = () => write(KEYS.seen, null);

export const loadLastSetup = () => read(KEYS.lastSetup, null);
export const saveLastSetup = (s) => write(KEYS.lastSetup, s);
