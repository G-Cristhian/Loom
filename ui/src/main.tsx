import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import { loadTheme } from "./lib/theme";

// Apply saved settings and migrate the old theme before rendering any UI.
void loadTheme().then(() => {
  createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
});
