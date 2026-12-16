import { useSyncExternalStore } from "react";
import { isTheme, type Theme } from "../../../src/settings/settings";
import { request } from "./bridge-request";
import { THEME_KEY } from "./storage-keys";
export type { Theme } from "../../../src/settings/settings";

let theme: Theme = "light";
let saveFailed = false;
const listeners = new Set<() => void>();
function applyTheme(value: Theme) {
  theme = value;
  if (value === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", value);
  listeners.forEach((listener) => listener());
}

export async function loadTheme(): Promise<void> {
  let value: Theme = "light";
  saveFailed = false;
  try {
    const settings = await request(() => window.loom.settings.get());
    value = settings.theme ?? "light";
    try {
      const legacy = localStorage.getItem(THEME_KEY);
      if (settings.theme === undefined && isTheme(legacy)) {
        value = legacy;
        try { await request(() => window.loom.settings.setTheme(legacy)); }
        catch (error) { saveFailed = true; throw error; }
      }
      localStorage.removeItem(THEME_KEY);
    } catch { /* Keep the choice for this run and retry an unsaved migration next time. */ }
  } catch { /* Light is the default when settings are unavailable. */ }
  applyTheme(value);
}

function setTheme(value: Theme) {
  applyTheme(value);
  void request(() => window.loom.settings.setTheme(value)).then(
    () => { saveFailed = false; },
    () => { saveFailed = true; },
  ).finally(() => listeners.forEach((listener) => listener()));
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useTheme() {
  return [useSyncExternalStore(subscribe, () => theme), setTheme,
    useSyncExternalStore(subscribe, () => saveFailed)] as const;
}
