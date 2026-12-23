import type { LoomBridge } from "../../../src/bridge";
import { S } from "../../../src/strings";
import channels from "./web-channels.json";

const eventChannels: Record<string, string> = {
  "agentTests.onProgress": "agentTests:progress", "guardrails.onHeldChanged": "guardrails:heldChanged",
  "agents.onKnowledgeBaseChanged": "agents:knowledgeBaseChanged", "workflows.onRunChanged": "workflows:run-changed",
  "schedules.onOpen": "schedules:open", "schedules.onStatusChanged": "schedules:statusChanged",
  "schedules.onRunsChanged": "schedules:runsChanged", "sessions.onEvent": "sessions:event", "share.onChanged": "share:changed",
  "browserAccess.onChanged": "browserAccess:changed",
};

/** Installs the same bridge methods as the preload, backed by authenticated HTTP. */
export async function installWebBridge(): Promise<void> {
  if (window.loom) return;
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  let stream: EventSource | undefined, overlay: HTMLElement | undefined, authenticated = false, stopped = false, delay = 1000;
  let startResolve: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => { startResolve = resolve; });
  function removeOverlay() { overlay?.remove(); overlay = undefined; }
  function screen(title: string, detail: string): HTMLElement {
    removeOverlay();
    const outer = document.createElement("div");
    Object.assign(outer.style, { position: "fixed", inset: "0", zIndex: "2147483647", background: "#fff", color: "#222", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "sans-serif" });
    const inner = document.createElement("div"); Object.assign(inner.style, { maxWidth: "28rem", padding: "2rem" });
    const heading = document.createElement("h1"); heading.textContent = title;
    const description = document.createElement("p"); description.textContent = detail;
    inner.append(heading, description); outer.append(inner); document.body.append(outer); overlay = outer; return inner;
  }
  async function login(passcode: string): Promise<boolean> {
    try {
      const result = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ passcode }) });
      if (!result.ok) return false;
      if (authenticated) { location.reload(); return true; }
      authenticated = true; removeOverlay(); connect(); startResolve?.(); startResolve = undefined; return true;
    } catch { offline(); return false; }
  }
  function prompt() {
    stream?.close();
    const panel = screen(S.browserAccess.loginTitle, S.browserAccess.loginDescription);
    const form = document.createElement("form"), input = document.createElement("input"), button = document.createElement("button"), message = document.createElement("p");
    input.type = "password"; input.autocomplete = "current-password"; input.placeholder = S.browserAccess.passcode; input.required = true;
    button.type = "submit"; button.textContent = S.browserAccess.signIn;
    form.append(input, button, message); panel.append(form); input.focus();
    form.addEventListener("submit", (event) => { event.preventDefault(); button.disabled = true; void login(input.value).then((ok) => { if (!ok) message.textContent = S.browserAccess.loginFailed; }).finally(() => { button.disabled = false; }); });
  }
  async function ping(): Promise<number> {
    try { return (await fetch("/api/ping", { cache: "no-store" })).status; } catch { return 0; }
  }
  function offline() {
    if (stopped) return; stopped = true; stream?.close();
    screen(S.browserAccess.notRunning, S.browserAccess.openDesktop);
    const retry = async () => {
      const status = await ping();
      if (status) { location.reload(); return; }
      delay = Math.min(delay * 2, 30_000); window.setTimeout(() => void retry(), delay);
    };
    window.setTimeout(() => void retry(), delay);
  }
  function connect() {
    stream?.close(); stream = new EventSource("/api/events");
    for (const channel of new Set(Object.values(eventChannels))) stream.addEventListener(channel, (event) => {
      try { const value: unknown = JSON.parse((event as MessageEvent).data); listeners.get(channel)?.forEach((callback) => callback(value)); } catch { /* Ignore malformed messages. */ }
    });
    stream.onerror = () => { void ping().then((status) => { if (status === 401) prompt(); else if (!status) offline(); }); };
  }
  const bridge: Record<string, Record<string, (...args: never[]) => unknown>> = {};
  for (const [scope, methods] of Object.entries(channels)) {
    bridge[scope] = {};
    for (const [method, channel] of Object.entries(methods)) {
      bridge[scope][method] = (async (...args: unknown[]) => {
        if (channel === "editor:write" && args.length === 4) args.push(false);
        try {
          const response = await fetch("/api/invoke", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel, args, undefinedArgs: args.flatMap((value, index) => value === undefined ? [index] : []) }) });
          if (response.status === 401) { prompt(); return { ok: false, code: "storage" }; }
          if (!response.ok) return { ok: false, code: "storage" };
          return await response.json();
        } catch { offline(); return { ok: false, code: "storage" }; }
      }) as (...args: never[]) => unknown;
    }
  }
  for (const [method, channel] of Object.entries(eventChannels)) {
    const [scope, name] = method.split("."); bridge[scope] ??= {};
    bridge[scope][name] = ((callback: (value: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set(); set.add(callback); listeners.set(channel, set);
      return () => set.delete(callback);
    }) as (...args: never[]) => unknown;
  }
  window.loom = bridge as unknown as LoomBridge;
  const fragment = new URLSearchParams(location.hash.slice(1));
  const passcode = fragment.get("k");
  if (passcode !== null) { history.replaceState(null, "", location.pathname + location.search); if (!await login(passcode) && !stopped) prompt(); }
  else {
    const status = await ping();
    if (status === 200) { authenticated = true; connect(); startResolve?.(); startResolve = undefined; }
    else if (status === 401) prompt(); else offline();
  }
  return ready;
}
