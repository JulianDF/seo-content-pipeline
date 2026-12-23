// Applies the saved theme before the app renders. Loaded as an external script (CSP: no inline scripts).
(() => {
  try {
    const saved = localStorage.getItem("scp.theme");
    if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
  } catch {
    // Storage unavailable: follow the system preference.
  }
})();
