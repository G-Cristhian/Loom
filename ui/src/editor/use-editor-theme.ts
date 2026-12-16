import { useEffect, useState } from "react";
import { useTheme } from "../lib/theme";

export function useEditorTheme() {
  const [theme] = useTheme();
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    if (theme !== "auto") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const change = () => setDark(query.matches);
    change(); query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [theme]);
  return theme === "dark" || (theme === "auto" && dark) ? "vs-dark" : "vs";
}
