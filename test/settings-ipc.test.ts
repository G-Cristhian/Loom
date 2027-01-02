import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsFileStore } from "../src/settings-files.js";
import { RELEASES_URL } from "../src/settings-ipc.js";
import { ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-settings-ipc-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const settings = new SettingsFileStore(root);
  await settings.initialize();
  const options = {
    settings,
    root,
    version: "1.2.3",
    platform: "darwin",
    claude: { detected: vi.fn(() => "/fake/claude") },
    codex: { detected: vi.fn(() => undefined) },
    gemini: { detected: vi.fn(() => "/fake/gemini") },
  };
  return { ...options, ...ipcFixture({ settings: options }) };
}
const channels = [
  "settings:get",
  "settings:setGuardrails",
  "settings:setTheme",
  "settings:chooseCliPath",
  "settings:resetCliPath",
  "settings:info",
  "settings:openDataFolder",
  "settings:openReleases",
];
const args = (channel: string) =>
  channel === "settings:setGuardrails"
    ? [[]]
    : channel === "settings:setTheme"
      ? ["dark"]
      : channel.endsWith("CliPath")
        ? ["claude"]
        : [];

it("registers only the new channels and returns settings, version, platform and CLI info", async () => {
  const f = await fixture();
  expect([...f.handlers.keys()]).toEqual(channels);
  expect(f.handlers.has("settings:setCliPath")).toBe(false);
  expect(await f.invoke("settings:get")).toEqual({ ok: true, value: {} });
  expect(await f.invoke("settings:setTheme", "auto")).toMatchObject({
    ok: true,
    value: { theme: "auto" },
  });
  expect(await f.invoke("settings:info")).toEqual({
    ok: true,
    value: {
      version: "1.2.3",
      platform: "darwin",
      dataFolder: root,
      cli: {
        claude: { detected: "/fake/claude" },
        codex: { detected: undefined },
        gemini: { detected: "/fake/gemini" },
      },
    },
  });
});

it.each(channels)(
  "rejects invalid argument counts and untrusted senders for %s",
  async (channel) => {
    const f = await fixture();
    const valid = args(channel);
    expect(await f.invoke(channel, ...valid, "/renderer/path")).toEqual({
      ok: false,
      code: "invalid",
    });
    if (valid.length)
      expect(await f.invoke(channel, ...valid.slice(1))).toEqual({ ok: false, code: "invalid" });
    for (const event of [
      { ...f.event, sender: {} },
      { ...f.event, senderFrame: {} },
    ]) {
      expect(await f.handlers.get(channel)!(event as typeof f.event, ...valid)).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke(channel, ...valid)).toEqual({ ok: false, code: "invalid" });
    expect(f.external.openPath).not.toHaveBeenCalled();
    expect(f.external.openExternal).not.toHaveBeenCalled();
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
  },
);

it.each([
  ["settings:setTheme", null],
  ["settings:setTheme", "bad"],
  ["settings:chooseCliPath", "unknown"],
  ["settings:chooseCliPath", {}],
  ["settings:resetCliPath", null],
  ["settings:resetCliPath", "/renderer/path"],
])("rejects invalid argument types and values: %j", async (channel, value) => {
  expect(await (await fixture()).invoke(channel as string, value)).toEqual({
    ok: false,
    code: "invalid",
  });
});

it.each(["claude", "codex", "gemini"] as const)(
  "chooses, revalidates and resets a %s override with a fake dialog",
  async (backend) => {
    const f = await fixture();
    const command = join(root, "fixture-cli");
    await fs.writeFile(command, "fake", { mode: 0o700 });
    const key = `${backend}Path` as const;
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [command] });
    expect(await f.invoke("settings:chooseCliPath", backend)).toMatchObject({
      ok: true,
      value: { [key]: command },
    });
    expect(f.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(f.window, {
      properties: ["openFile"],
    });
    expect(await f.invoke("settings:info")).toMatchObject({
      ok: true,
      value: { cli: { [backend]: { override: command, overrideValid: true } } },
    });
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: ["/ignored"] });
    expect(await f.invoke("settings:chooseCliPath", backend)).toMatchObject({
      ok: true,
      value: { [key]: command },
    });
    await fs.rm(command);
    expect(await f.invoke("settings:info")).toMatchObject({
      ok: true,
      value: { cli: { [backend]: { override: command, overrideValid: false } } },
    });
    expect(f[backend].detected).not.toHaveBeenCalled();
    for (const path of [command, root, "relative", ""]) {
      f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] });
      expect(await f.invoke("settings:chooseCliPath", backend)).toEqual({
        ok: false,
        code: "invalid",
      });
      expect(f.settings.current[key]).toBe(command);
    }
    expect(await f.invoke("settings:resetCliPath", backend)).toMatchObject({
      ok: true,
      value: { [key]: undefined },
    });
    await f.invoke("settings:info");
    expect(f[backend].detected).toHaveBeenCalledOnce();
  },
);

it("reports unreadable settings and neither detects CLIs nor opens a picker", async () => {
  await fs.mkdir(join(root, "settings.json"));
  const f = await fixture();
  expect(await f.invoke("settings:get")).toEqual({ ok: true, value: { loadFailed: true } });
  expect(await f.invoke("settings:info")).toMatchObject({
    ok: true,
    value: { cli: { claude: {}, codex: {}, gemini: {} } },
  });
  for (const backend of ["claude", "codex", "gemini"] as const) {
    expect(f[backend].detected).not.toHaveBeenCalled();
    expect(await f.invoke("settings:chooseCliPath", backend)).toEqual({
      ok: false,
      code: "storage",
    });
    expect(await f.invoke("settings:resetCliPath", backend)).toEqual({
      ok: false,
      code: "storage",
    });
  }
  expect(await f.invoke("settings:setTheme", "dark")).toEqual({ ok: false, code: "storage" });
  expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
});

it("opens only the fixed data folder and releases URL, sanitizing failures", async () => {
  const f = await fixture();
  expect(await f.invoke("settings:openDataFolder")).toEqual({ ok: true, value: undefined });
  expect(f.external.openPath).toHaveBeenCalledExactlyOnceWith(root);
  expect(await f.invoke("settings:openReleases")).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES_URL);
  f.external.openPath.mockResolvedValueOnce("private error");
  expect(await f.invoke("settings:openDataFolder")).toEqual({ ok: false, code: "storage" });
  f.external.openExternal.mockRejectedValueOnce(new Error("private error"));
  expect(await f.invoke("settings:openReleases")).toEqual({ ok: false, code: "storage" });
});

it("returns a plain regex validation error on save", async () => {
  const f = await fixture();
  expect(
    await f.invoke("settings:setGuardrails", [
      { id: "one", name: "Bad", type: "regex", pattern: "(a+)+", action: "hold", enabled: true },
    ]),
  ).toEqual({ ok: false, code: "invalid", message: expect.any(String) });
  expect((await f.settings.get()).guardrails).toBeUndefined();
});
