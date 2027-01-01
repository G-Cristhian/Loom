import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./workspace.css";
import { installWebBridge } from "./lib/web-bridge";
import { loadTheme } from "./lib/theme";

// Apply saved settings and migrate the old theme before rendering any UI.
void installWebBridge().then(() => loadTheme()).then(async () => {
  const { App } = await import("./App");
  createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
});
