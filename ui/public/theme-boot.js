// Apply the main process theme before first paint. The hash remains available to the router.
(() => {
  const theme = new URLSearchParams(location.search).get("theme");
  const root = document.documentElement;
  if (theme === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
})();
