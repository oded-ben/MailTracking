// Applies the stored light/dark choice. Loaded in <head> without defer so the
// page never flashes the wrong colours first.
(function () {
  try {
    var t = localStorage.getItem('mt-theme');
    if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
  } catch (e) { /* storage blocked: follow the system */ }
})();
