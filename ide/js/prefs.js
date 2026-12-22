// The theme and text size the person chose, applied before the page is drawn
// so it never shows the default first. A plain script (not a module) in
// <head>: modules run only after the page is parsed. app.js reads the keys
// and the allowed values from TINYSCAN_PREFS and saves changes.
(function () {
  'use strict';
  var P = {
    THEME_KEY: 'tinyscan.theme', FONT_KEY: 'tinyscan.fontScale',
    THEMES: ['auto', 'dark', 'light'], FONT_STEPS: [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2],
  };
  var get = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  P.theme = get(P.THEME_KEY);
  if (P.THEMES.indexOf(P.theme) < 0) P.theme = 'auto';
  P.font = Number(get(P.FONT_KEY));
  if (P.FONT_STEPS.indexOf(P.font) < 0) P.font = 1;
  var root = document.documentElement;
  if (P.theme !== 'auto') root.setAttribute('data-theme', P.theme);
  root.style.setProperty('--k', String(P.font));
  window.TINYSCAN_PREFS = P;
})();
