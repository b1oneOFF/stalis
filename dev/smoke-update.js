// Vérifie la détection des mises à jour sur les vraies releases GitHub
// (STALIS_SMOKE=dev/smoke-update.js STALIS_UPDATE_TEST=1.0.0 Stalis.exe)
(async () => {
  for (let i = 0; i < 50 && !window.__stalis; i++) await new Promise((r) => setTimeout(r, 200));
  return window.stalis.updateCheck();
})();
