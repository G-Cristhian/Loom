import type { IpcMain, WebContents } from "electron";
import { randomBytes } from "node:crypto";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { DEFAULT_BROWSER_ACCESS, type BrowserAccessSettings } from "./settings/settings.js";
import type { SettingsFileStore } from "./settings-files.js";
import type { createWebAccessServer } from "./web-access-server.js";
import type { BrowserAccessStatus } from "./bridge.js";

export function registerBrowserAccessHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents, settings: SettingsFileStore, server: ReturnType<typeof createWebAccessServer>) {
  let pending = Promise.resolve(), closed = false, startupError: string | undefined;
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => { const work = pending.then(fn); pending = work.then(() => {}, () => {}); return work; };
  const current = () => ({ ...DEFAULT_BROWSER_ACCESS, ...settings.current.browserAccess });
  const status = (): BrowserAccessStatus => {
    const config = current(), urls = server.urls();
    return { enabled: config.enabled, network: config.network, port: server.port() || config.port, urls,
      ...(startupError ? { error: startupError } : {}),
      link: urls[config.network === "lan" && urls.length > 1 ? 1 : 0] && config.passcode ? `${urls[config.network === "lan" && urls.length > 1 ? 1 : 0]}#k=${config.passcode}` : null };
  };
  const changed = () => { if (!contents.isDestroyed()) contents.send("browserAccess:changed", status()); };
  async function start(config: BrowserAccessSettings) {
    if (!config.passcode) { config.passcode = randomBytes(32).toString("base64url"); await settings.setBrowserAccess({ ...config, enabled: false }); }
    await server.start({ ...config, passcode: config.passcode });
    if (server.port() !== config.port || !settings.current.browserAccess?.enabled) {
      try { await settings.setBrowserAccess({ ...config, port: server.port() }); }
      catch (error) { await server.stop(); throw error; }
    }
  }
  const handle = storageHandler(ipcMain, contents);
  handle("browserAccess:get", 0, async () => status());
  handle("browserAccess:set", 1, (input) => enqueue(async () => {
    if (closed) throw new StorageError("storage");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new StorageError("invalid");
    const value = input as Record<string, unknown>;
    if (Object.keys(value).some((key) => key !== "enabled" && key !== "network")
      || (value.enabled !== undefined && typeof value.enabled !== "boolean")
      || (value.network !== undefined && value.network !== "local" && value.network !== "lan")) throw new StorageError("invalid");
    const previous = current();
    const next: BrowserAccessSettings = { ...previous, ...(value.enabled !== undefined ? { enabled: value.enabled as boolean } : {}), ...(value.network !== undefined ? { network: value.network as "local" | "lan" } : {}) };
    if (next.enabled && !next.passcode) next.passcode = randomBytes(32).toString("base64url");
    if (!next.enabled) {
      await server.stop();
      await settings.setBrowserAccess(next);
    } else if (!previous.enabled || previous.network !== next.network || !server.port()) {
      try {
        await start(next);
        await settings.setBrowserAccess({ ...next, port: server.port() });
      } catch (error) {
        await server.stop();
        startupError = error instanceof Error ? error.message : "Could not start browser access";
        await settings.setBrowserAccess({ ...next, enabled: false });
        changed();
        throw new StorageError("storage", undefined, "storage", startupError);
      }
    } else await settings.setBrowserAccess(next);
    startupError = undefined;
    changed(); return status();
  }));
  handle("browserAccess:newPasscode", 0, () => enqueue(async () => {
    if (closed) throw new StorageError("storage");
    const config = current(); config.passcode = randomBytes(32).toString("base64url");
    await settings.setBrowserAccess(config); server.changePasscode(config.passcode); changed(); return status();
  }));
  return { async start() {
    if (!closed && current().enabled) await enqueue(async () => {
      if (closed) return;
      try { await start(current()); startupError = undefined; }
      catch (error) {
        startupError = error instanceof Error ? error.message : "Could not start browser access";
        console.error("Could not start browser access", error);
        await server.stop();
        changed();
      }
    });
  }, stop: () => { closed = true; return enqueue(() => server.stop()); } };
}
