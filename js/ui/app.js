// Point d'entrée de l'application.

import { app, registerScreens, mountRoot, render, go } from './core.js';
import { loadBank } from '../engine/bank.js';
import { home, loading, setup } from './screens/home.js';
import { rules, settings, bank } from './screens/info.js';
import * as play from './screens/play.js';

registerScreens({
  loading,
  home,
  setup,
  rules,
  settings,
  bank,
  step_choose: play.step_choose,
  step_ask: play.step_ask,
  step_arbitrage: play.step_arbitrage,
  step_reveal: play.step_reveal,
  step_turnEnd: play.step_turnEnd,
  step_over: play.step_over,
  overlay_menu: play.overlay_menu,
});

mountRoot(document.getElementById('app'));
render();

loadBank()
  .then((b) => {
    app.bank = b;
    go('home');
  })
  .catch((e) => {
    app.bankError = e.message || String(e);
    render();
  });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // Une nouvelle version prend la main : on recharge pour l'afficher tout de suite
  // (la partie en cours est sauvegardée et peut être reprise).
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // Sur iPhone, l'app reste souvent en mémoire : on revérifie à chaque retour.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
  });
}
