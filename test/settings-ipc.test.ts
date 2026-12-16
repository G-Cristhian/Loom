import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsFileStore } from "../src/settings-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { RELEASES_URL } from "../src/settings-ipc.js";
import { ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-settings-ipc-")); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
function fixture() {
  const settings = new SettingsFileStore(root);
  const sessions = new SessionFileStore(root);
  const sessionRunner = { busy: vi.fn(() => false) };
  const options = { settings, sessions, sessionRunner, root, version: "1.2.3", platform: "darwin",
    claude: { detected: vi.fn(() => "/fake/claude") }, codex: { detected: vi.fn(() => undefined) } };
  return { ...options, ...ipcFixture({ settings: options }) };
}
const channels = ["settings:get", "settings:setTheme", "settings:setCliPath", "settings:info", "settings:openDataFolder", "settings:openReleases", "sessions:clear"];
const args = (channel: string) => channel === "settings:setTheme" ? ["dark"] : channel === "settings:setCliPath" ? ["claude", ""] : [];

it("registers the exact channels and returns settings, version, platform and detected paths", async () => {
  const f = fixture();
  expect([...f.handlers.keys()]).toEqual(channels);
  expect(await f.invoke("settings:get")).toEqual({ ok: true, value: { theme: "light", themeSaved: false } });
  expect(await f.invoke("settings:setTheme", "auto")).toMatchObject({ ok: true, value: { theme: "auto", themeSaved: true } });
  expect(await f.invoke("settings:info")).toEqual({ ok: true, value: { version: "1.2.3", platform: "darwin", dataFolder: root, detected: { claude: "/fake/claude", codex: undefined } } });
});

it.each(channels)("rejects invalid argument counts and untrusted senders for %s", async (channel) => {
  const f = fixture();
  const valid = args(channel);
  expect(await f.invoke(channel, ...valid, "extra")).toEqual({ ok: false, code: "invalid" });
  if (valid.length) expect(await f.invoke(channel, ...valid.slice(1))).toEqual({ ok: false, code: "invalid" });
  for (const event of [{ ...f.event, sender: {} }, { ...f.event, senderFrame: {} }]) {
    expect(await f.handlers.get(channel)!(event as typeof f.event, ...valid)).toEqual({ ok: false, code: "invalid" });
  }
  f.contents.isDestroyed.mockReturnValue(true);
  expect(await f.invoke(channel, ...valid)).toEqual({ ok: false, code: "invalid" });
  expect(f.external.openPath).not.toHaveBeenCalled(); expect(f.external.openExternal).not.toHaveBeenCalled();
});

it.each([["settings:setTheme", null], ["settings:setTheme", "bad"], ["settings:setCliPath", "gemini", ""],
  ["settings:setCliPath", "claude", null], ["settings:setCliPath", "codex", "relative"], ["settings:setCliPath", {}, ""]])(
  "rejects invalid argument types and values: %j", async (channel, ...values) => {
    expect(await fixture().invoke(channel as string, ...values)).toEqual({ ok: false, code: "invalid" });
  });

it("saves only runnable overrides, clears them and keeps current synchronized", async () => {
  const f = fixture();
  const command = join(root, "fixture-cli");
  await fs.writeFile(command, "fake", { mode: 0o700 });
  for (const backend of ["claude", "codex"]) {
    expect(await f.invoke("settings:setCliPath", backend, command)).toMatchObject({ ok: true });
    expect(f.settings.current[backend === "claude" ? "claudePath" : "codexPath"]).toBe(command);
    expect(await f.invoke("settings:setCliPath", backend, "")).toMatchObject({ ok: true });
  }
  await fs.rm(command);
  expect(await f.invoke("settings:setCliPath", "claude", command)).toEqual({ ok: false, code: "invalid" });
});

it("opens only the fixed data folder and releases URL, sanitizing failures", async () => {
  const f = fixture();
  expect(await f.invoke("settings:openDataFolder")).toEqual({ ok: true, value: undefined });
  expect(f.external.openPath).toHaveBeenCalledExactlyOnceWith(root);
  expect(await f.invoke("settings:openReleases")).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES_URL);
  f.external.openPath.mockResolvedValueOnce("private error");
  expect(await f.invoke("settings:openDataFolder")).toEqual({ ok: false, code: "storage" });
  f.external.openExternal.mockRejectedValueOnce(new Error("private error"));
  expect(await f.invoke("settings:openReleases")).toEqual({ ok: false, code: "storage" });
});

it("refuses clearing while busy, then clears through session storage and reports storage failures", async () => {
  const f = fixture();
  await f.sessions.initialize();
  await f.sessions.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "Hello" });
  f.sessionRunner.busy.mockReturnValue(true);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "busy" });
  expect(await f.sessions.list()).toHaveLength(1);
  f.sessionRunner.busy.mockReturnValue(false);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: true, value: undefined });
  expect(await f.sessions.list()).toEqual([]);
  vi.spyOn(f.sessions, "clear").mockRejectedValueOnce(new Error("private failure"));
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "storage" });
});
