import type { LoomBridge } from "../../../src/bridge";
import { S } from "../../../src/strings";
import channels from "./web-channels.json";

const eventChannels: Record<string, string> = {
  "agentTests.onProgress": "agentTests:progress",
  "guardrails.onHeldChanged": "guardrails:heldChanged",
  "agents.onKnowledgeBaseChanged": "agents:knowledgeBaseChanged",
  "workflows.onRunChanged": "workflows:run-changed",
  "schedules.onOpen": "schedules:open",
  "schedules.onStatusChanged": "schedules:statusChanged",
  "schedules.onRunsChanged": "schedules:runsChanged",
  "sessions.onEvent": "sessions:event",
  "share.onChanged": "share:changed",
  "browserAccess.onChanged": "browserAccess:changed",
};

export async function installWebBridge(): Promise<void> {
  if (window.loom) return;
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const tokenKey = "loom.browserAccess.token";
  let token = localStorage.getItem(tokenKey) ?? "";
  let stream: AbortController | undefined,
    overlay: HTMLElement | undefined,
    authenticated = false,
    stopped = false,
    delay = 1000;
  const auth = () => ({ Authorization: `Bearer ${token}` });
  let startResolve: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => {
    startResolve = resolve;
  });
  function removeOverlay() {
    overlay?.remove();
    overlay = undefined;
  }
  function screen(title: string, detail: string): HTMLElement {
    removeOverlay();
    const outer = document.createElement("div");
    outer.className =
      "fixed inset-0 z-[2147483647] flex items-center justify-center bg-background text-foreground p-6";
    const inner = document.createElement("div");
    inner.className =
      "browser-entry-panel panel w-full max-w-md rounded-xl border bg-card p-8 shadow-sm form";
    const heading = document.createElement("h1");
    heading.className = "text-2xl font-semibold";
    heading.textContent = title;
    const description = document.createElement("p");
    description.className = "hint";
    description.textContent = detail;
    const brand = document.createElement("p");
    brand.className = "browser-entry-brand";
    brand.textContent = S.app.name;
    inner.append(brand, heading, description);
    outer.append(inner);
    document.body.append(outer);
    overlay = outer;
    return inner;
  }
  async function login(credentials: { passcode: string } | { code: string }): Promise<boolean> {
    try {
      const result = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
      });
      if (!result.ok) return false;
      const data = (await result.json()) as { token?: unknown };
      if (typeof data.token !== "string" || !data.token) return false;
      token = data.token;
      localStorage.setItem(tokenKey, token);
      if (authenticated) {
        location.reload();
        return true;
      }
      authenticated = true;
      removeOverlay();
      connect();
      startResolve?.();
      startResolve = undefined;
      return true;
    } catch {
      offline();
      return false;
    }
  }
  function prompt() {
    stream?.abort();
    token = "";
    localStorage.removeItem(tokenKey);
    const panel = screen(S.browserAccess.loginTitle, S.browserAccess.loginDescription);
    const form = document.createElement("form"),
      input = document.createElement("input"),
      button = document.createElement("button"),
      message = document.createElement("p");
    form.className = "form";
    input.className =
      "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm";
    button.className =
      "inline-flex h-9 items-center justify-center self-start rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground";
    message.className = "error";
    message.setAttribute("role", "alert");
    input.setAttribute("aria-label", S.browserAccess.passcode);
    input.type = "password";
    input.autocomplete = "current-password";
    input.placeholder = S.browserAccess.passcode;
    input.required = true;
    button.type = "submit";
    button.textContent = S.browserAccess.signIn;
    form.append(input, button, message);
    panel.append(form);
    input.focus();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      button.disabled = true;
      void login({ passcode: input.value })
        .then((ok) => {
          if (!ok) message.textContent = S.browserAccess.loginFailed;
        })
        .finally(() => {
          button.disabled = false;
        });
    });
  }
  async function ping(): Promise<number> {
    try {
      return (await fetch("/api/ping", { cache: "no-store", headers: auth() })).status;
    } catch {
      return 0;
    }
  }
  function offline() {
    if (stopped) return;
    stopped = true;
    stream?.abort();
    screen(S.browserAccess.notRunning, S.browserAccess.openDesktop);
    const retry = async () => {
      const status = await ping();
      if (status) {
        location.reload();
        return;
      }
      delay = Math.min(delay * 2, 30_000);
      window.setTimeout(() => void retry(), delay);
    };
    window.setTimeout(() => void retry(), delay);
  }
  function connect() {
    stream?.abort();
    const controller = new AbortController();
    stream = controller;
    void (async () => {
      try {
        const response = await fetch("/api/events", { headers: auth(), signal: controller.signal });
        if (response.status === 401) {
          prompt();
          return;
        }
        if (!response.ok || !response.body) throw new Error("stream unavailable");
        const reader = response.body.getReader(),
          decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const event = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            let channel = "";
            const data: string[] = [];
            for (const line of event.split("\n")) {
              if (line.startsWith("event:")) channel = line.slice(6).trim();
              else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
            }
            if (channel && data.length)
              try {
                const value: unknown = JSON.parse(data.join("\n"));
                listeners.get(channel)?.forEach((callback) => callback(value));
              } catch {}
          }
        }
        if (!controller.signal.aborted) throw new Error("stream ended");
      } catch {
        if (controller.signal.aborted) return;
        const status = await ping();
        if (status === 401) prompt();
        else if (!status) offline();
        else window.setTimeout(connect, 1000);
      }
    })();
  }
  const bridge: Record<string, Record<string, (...args: never[]) => unknown>> = {};
  for (const [scope, methods] of Object.entries(channels)) {
    bridge[scope] = {};
    for (const [method, channel] of Object.entries(methods)) {
      bridge[scope][method] = (async (...args: unknown[]) => {
        if (channel === "editor:write" && args.length === 4) args.push(false);
        try {
          const response = await fetch("/api/invoke", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...auth() },
            body: JSON.stringify({
              channel,
              args,
              undefinedArgs: args.flatMap((value, index) => (value === undefined ? [index] : [])),
            }),
          });
          if (response.status === 401) {
            prompt();
            return { ok: false, code: "storage" };
          }
          if (!response.ok) return { ok: false, code: "storage" };
          return await response.json();
        } catch {
          offline();
          return { ok: false, code: "storage" };
        }
      }) as (...args: never[]) => unknown;
    }
  }
  for (const [method, channel] of Object.entries(eventChannels)) {
    const [scope, name] = method.split(".");
    bridge[scope] ??= {};
    bridge[scope][name] = ((callback: (value: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(callback);
      listeners.set(channel, set);
      return () => set.delete(callback);
    }) as (...args: never[]) => unknown;
  }
  window.loom = Object.assign(bridge, { isWebBrowser: true }) as unknown as LoomBridge;
  const fragment = new URLSearchParams(location.hash.slice(1));
  const code = fragment.get("code");
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  if (code !== null) {
    if (!(await login({ code })) && !stopped) prompt();
  } else {
    const status = await ping();
    if (status === 200) {
      authenticated = true;
      connect();
      startResolve?.();
      startResolve = undefined;
    } else if (status === 401) prompt();
    else offline();
  }
  return ready;
}
