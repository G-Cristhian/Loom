// Runs the desktop app with live reload: Vite hot-updates ui/, and Electron restarts when src/ compiles.
// Extra arguments go to Electron, such as `npm run dev -- --user-data-dir=/some/folder`.
import electron from "electron";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const root = path("..");
const source = path("../src");
const log = (message) => console.log(`[dev] ${message}`);

const server = await createServer({
  configFile: path("../ui/vite.config.ts"),
  // Keep this cache apart from `npm run preview`, so both can run at once.
  cacheDir: path("../node_modules/.vite-dev"),
  plugins: [{
    name: "loom-dev-csp",
    transformIndexHtml: {
      order: "pre",
      // The desktop policy blocks Vite's inline script and live-reload socket. Relax only those two.
      handler: (html) => html
        .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        .replace("connect-src 'none'", "connect-src 'self' ws://127.0.0.1:5189"),
    },
  }],
  server: {
    host: "127.0.0.1", port: 5189, strictPort: true,
    fs: { allow: [path("../ui"), source, path("../node_modules")] },
  },
});

let child;
let stopping = false;
let restarting = false;
let working = false;
let pending = false;
let timer;

function compile() {
  return new Promise((resolve) => {
    const tsc = spawn(process.execPath, [path("../node_modules/typescript/bin/tsc"), "--noEmitOnError"], { cwd: root, stdio: "inherit" });
    tsc.on("error", (error) => { console.error(error.message); resolve(false); });
    tsc.on("exit", (code) => resolve(code === 0));
  });
}

function launch() {
  const env = { ...process.env, LOOM_DEV_URL: "http://127.0.0.1:5189/index.html" };
  delete env.ELECTRON_RUN_AS_NODE;
  const started = Date.now();
  // Its own process group, so Ctrl+C reaches it once, through stop(). A second signal would skip saving.
  const current = spawn(electron, [root, ...process.argv.slice(2)], { cwd: root, env, stdio: "inherit", detached: process.platform !== "win32" });
  child = current;
  current.on("error", (error) => { console.error(error.message); void stop(1); });
  current.on("exit", (code) => {
    child = undefined;
    if (restarting || stopping) return;
    if (code !== 0) { log("Loom stopped unexpectedly. Save a file in src/ to start it again."); return; }
    if (Date.now() - started < 3_000) log("Loom closed right away. If another Loom window is open, quit it and try again.");
    void stop(0);
  });
}

async function closeApp() {
  const current = child;
  if (!current) return;
  const exited = new Promise((resolve) => current.once("exit", resolve));
  current.kill("SIGTERM");
  await exited;
}

async function rebuild() {
  if (working) { pending = true; return; }
  working = true;
  do {
    pending = false;
    const ok = await compile();
    if (stopping) return;
    if (!ok) { log("Fix the errors above and save to try again."); continue; }
    if (pending) continue;
    if (child) log("src/ changed. Restarting Loom...");
    restarting = true;
    await closeApp();
    restarting = false;
    if (!stopping) launch();
  } while (pending && !stopping);
  working = false;
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  await closeApp();
  await server.close();
  process.exit(code);
}

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void stop(0));

await server.listen();
server.watcher.add(source);
server.watcher.on("all", (event, file) => {
  if (!file.startsWith(source + sep) || !/\.c?ts$/.test(file) || event.endsWith("Dir")) return;
  clearTimeout(timer);
  timer = setTimeout(() => void rebuild(), 150);
});
if (!existsSync(path("../dist/ui/index.html"))) log("Browser access needs one `npm run build` first. The desktop window doesn't.");
log("Live reload is on. Close Loom or press Ctrl+C to stop.");
await rebuild();
