(function () {
  try {
    var saved = localStorage.getItem("pios-theme");
    var mode = saved === "dark" || saved === "light" || saved === "system" ? saved : "dark";
    var resolved = mode === "system"
      ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : mode;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = mode;
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = mode === "system" ? "dark light" : resolved;
  } catch (_e) {}
})();
