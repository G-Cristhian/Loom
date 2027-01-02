(() => {
  const theme = new URLSearchParams(location.search).get("theme");
  const root = document.documentElement;
  if (theme === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
})();
