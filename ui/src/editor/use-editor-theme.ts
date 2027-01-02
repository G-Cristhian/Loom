import type { Monaco } from "@monaco-editor/react";
import { useEffect, useState } from "react";
import { useTheme } from "../lib/theme";

export function defineEditorThemes(monaco: Monaco) {
  monaco.editor.defineTheme("loom-light", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: { "editor.background": "#ffffff" },
  });
  monaco.editor.defineTheme("loom-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: { "editor.background": "#1e1e1e" },
  });
}

export function useEditorTheme() {
  const [theme] = useTheme();
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    if (theme !== "auto") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const change = () => setDark(query.matches);
    change();
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [theme]);
  return theme === "dark" || (theme === "auto" && dark) ? "loom-dark" : "loom-light";
}
