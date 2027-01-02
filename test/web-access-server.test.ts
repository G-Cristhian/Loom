import { request } from "node:http";
import { inflateRawSync } from "node:zlib";
import { mkdtemp, rm, writeFile, readFile, stat, mkdir, symlink, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  BROWSER_CHANNELS,
  constantTimePasscode,
  createWebAccessServer,
} from "../src/web-access-server.js";
import { storageHandler, storageRegistry } from "../src/storage-ipc.js";
import { registerBrowserAccessHandlers } from "../src/browser-access-ipc.js";
import { AgentFileStore } from "../src/agent-files.js";
import { registerSessionHandlers } from "../src/session-ipc.js";
import { registerAgentHandlers } from "../src/agent-ipc.js";
import { agentInput, draft, fakeKeychain } from "./agent-fixtures.js";
import { SettingsFileStore } from "../src/settings-files.js";
import { exportProfileData } from "../src/profile-data.js";
import { TemplateFileStore } from "../src/template-files.js";
import { registerTemplateHandlers } from "../src/template-ipc.js";
import { ProjectFileStore } from "../src/project-files.js";
import { ProjectEditorStore } from "../src/project-editor.js";
import { registerProjectHandlers } from "../src/project-ipc.js";
import { registerEditorHandlers } from "../src/project-editor-ipc.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { registerScheduleHandlers } from "../src/schedule-ipc.js";
import { SessionFileStore } from "../src/session-files.js";
import { imageInput } from "./image-fixtures.js";
import { scheduleInput } from "./schedule-fixtures.js";
import { sessionInput } from "../src/sessions/session.js";
import { StorageError } from "../src/storage-result.js";
import type { IpcMain, WebContents } from "electron";
import type { SavedAgent } from "../src/agents/agent.js";
import type { VersionList } from "../src/agents/agent-versions.js";
import type { CustomTool } from "../src/tools/custom-tool.js";

type ApiBody = { ok?: boolean; code?: string; token?: string; value?: unknown };
function valueOf<T>(body: ApiBody): T {
  return body.value as T;
}
function customTool<T extends CustomTool["type"]>(
  agent: { tools: { custom: CustomTool[] } },
  index: number,
  type: T,
) {
  const tool = agent.tools.custom[index];
  if (tool.type !== type) throw new Error(`Expected a ${type} tool`);
  return tool as Extract<CustomTool, { type: T }>;
}

const roots: string[] = [],
  servers: ReturnType<typeof createWebAccessServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "loom-web-test-"));
  roots.push(root);
  await writeFile(join(root, "index.html"), "hello");
  let time = 1_000_000;
  const handlers = new Map<string, (...args: unknown[]) => Promise<ApiBody>>();
  const ipc = {
    handle: (channel: string, action: (...args: unknown[]) => Promise<ApiBody>) => {
      handlers.set(channel, action);
    },
  } as Pick<IpcMain, "handle">;
  const frame = {};
  const contents = {
    mainFrame: frame,
    isDestroyed: () => false,
    send: vi.fn(),
  } as unknown as WebContents;
  const handle = storageHandler(ipc, contents),
    save = vi.fn(async (...args: unknown[]) => args);
  handle("agents:save", [1, 2], save, async (...args) => {
    if (args[1]) throw new StorageError("desktopOnly");
    return save(...args);
  });
  handle("settings:get", 0, async () => ({
    theme: "dark",
    claudePath: "/secret/path",
    browserAccess: { passcode: "SECRET" },
  }));
  handle("settings:info", 0, async () => ({
    version: "1",
    platform: "test",
    dataFolder: "/private",
    cli: { codex: { detected: "/secret/path" } },
  }));
  for (const channel of ["claude:status", "codex:status", "gemini:status"])
    handle(channel, 0, async () => ({ connected: true, token: "SECRET", apiKey: "SECRET" }));
  handle("agents:list", 0, async () => []);
  handle("sessions:send", 2, async (id) => {
    server.broadcast("sessions:event", { type: "started", sessionId: id });
    return "sent";
  });
  const server = createWebAccessServer({
    registry: storageRegistry(ipc),
    uiDirectory: root,
    now: () => time,
  });
  servers.push(server);
  const settings = new SettingsFileStore(root);
  await settings.initialize();
  const manager = registerBrowserAccessHandlers(ipc, contents, settings, server);
  const invoke = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender: contents, senderFrame: frame }, ...args);
  async function start() {
    await server.start({ network: "local", port: 0, passcode: "secret" });
  }
  const call = (
    path: string,
    {
      method = "GET",
      data,
      token,
      host,
      origin,
      ip,
    }: {
      method?: string;
      data?: unknown;
      token?: string;
      host?: string;
      origin?: string | null;
      ip?: string;
    } = {},
  ) =>
    new Promise<{
      status: number;
      body: ApiBody;
      headers: import("node:http").IncomingHttpHeaders;
    }>((resolve, reject) => {
      const port = server.port();
      const payload = data === undefined ? undefined : JSON.stringify(data);
      const headers: Record<string, string> = { host: host ?? `127.0.0.1:${port}` };
      if (origin !== null && (method !== "GET" || origin !== undefined))
        headers.origin = origin ?? `http://127.0.0.1:${port}`;
      if (token) headers.authorization = `Bearer ${token}`;
      if (payload) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
      const req = request(
        { hostname: "127.0.0.1", port, path, method, headers, localAddress: ip },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.on("end", () => {
            let body: unknown;
            try {
              body = JSON.parse(text);
            } catch {
              body = text;
            }
            resolve({ status: res.statusCode!, body: body as ApiBody, headers: res.headers });
          });
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
  async function login(passcode = "secret") {
    const result = await call("/api/login", { method: "POST", data: { passcode } });
    return { ...result, token: result.body.token };
  }
  return {
    root,
    server,
    manager,
    settings,
    contents,
    ipc,
    invoke,
    start,
    call,
    login,
    save,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

it("defaults off, loads old settings and starts and stops through desktop IPC", async () => {
  const f = await fixture();
  await writeFile(join(f.root, "settings.json"), JSON.stringify({ theme: "dark" }));
  await f.settings.initialize();
  expect(await f.invoke("browserAccess:get")).toMatchObject({
    ok: true,
    value: { enabled: false, network: "local", urls: [] },
  });
  const on = await f.invoke("browserAccess:set", { enabled: true });
  expect(f.settings.current.browserAccess?.port).toBe(f.server.port());
  expect(on.value).not.toHaveProperty("link");
  const passcode = valueOf<string>(await f.invoke("browserAccess:revealPasscode"));
  const login = await f.login(passcode);
  expect(login.status).toBe(200);
  expect(JSON.stringify(await f.settings.get())).not.toContain(passcode);
  await f.invoke("browserAccess:newPasscode");
  expect((await f.invoke("browserAccess:revealPasscode")).value).not.toBe(passcode);
  expect((await f.call("/api/ping", { token: login.token })).status).toBe(401);
  await f.invoke("browserAccess:set", { enabled: false });
  expect(f.server.port()).toBe(0);
  await expect(f.call("/api/ping", { token: login.token })).rejects.toThrow();
  await f.invoke("browserAccess:set", { enabled: true });
  expect((await f.call("/api/ping", { token: login.token })).status).toBe(401);
});
it("authenticates, expires, logs out, rotates passcodes and compares different lengths safely", async () => {
  const f = await fixture();
  await f.start();
  expect(constantTimePasscode("abc", "abc")).toBe(true);
  expect(constantTimePasscode("abc", "abcd")).toBe(false);
  expect(constantTimePasscode("abc", "ab")).toBe(false);
  expect((await f.login("wrong")).status).toBe(401);
  const a = await f.login();
  expect(a.status).toBe(200);
  expect(a.headers["set-cookie"]).toBeUndefined();
  expect(a.headers).toMatchObject({
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  expect(a.headers["content-security-policy"]).toContain("default-src 'self'");
  f.advance(11 * 60 * 60 * 1000);
  expect((await f.call("/api/ping", { token: a.token })).status).toBe(200);
  f.advance(12 * 60 * 60 * 1000);
  expect((await f.call("/api/ping", { token: a.token })).status).toBe(401);
  const b = await f.login();
  await f.call("/api/logout", { method: "POST", token: b.token });
  expect((await f.call("/api/ping", { token: b.token })).status).toBe(401);
  const c = await f.login();
  f.server.changePasscode("new");
  expect((await f.call("/api/ping", { token: c.token })).status).toBe(401);
  expect((await f.login("new")).status).toBe(200);
});
it("limits failed attempts per address and globally, and resets after the window", async () => {
  const f = await fixture();
  await f.start();
  for (let n = 0; n < 5; n++) expect((await f.login("bad")).status).toBe(401);
  const blocked = await f.login("bad");
  expect(blocked.status).toBe(429);
  expect(blocked.headers["retry-after"]).toBe("300");
  f.advance(300_001);
  expect((await f.login()).status).toBe(200);
  for (let n = 1; n <= 30; n++) {
    if (n === 16) expect((await f.login()).status).toBe(200);
    expect(
      (
        await f.call("/api/login", {
          method: "POST",
          ip: `127.0.0.${n + 1}`,
          data: { passcode: "bad" },
        })
      ).status,
    ).toBe(401);
  }
  expect(
    (await f.call("/api/login", { method: "POST", ip: "127.0.0.40", data: { passcode: "secret" } }))
      .status,
  ).toBe(200);
  expect(
    (await f.call("/api/login", { method: "POST", ip: "127.0.0.41", data: { passcode: "wrong" } }))
      .status,
  ).toBe(429);
  f.advance(300_001);
  expect((await f.login()).status).toBe(200);
});
it("applies the failure limit to simultaneous login requests", async () => {
  const f = await fixture();
  await f.start();
  const results = await Promise.all(Array.from({ length: 10 }, () => f.login("wrong")));
  expect(results.filter((result) => result.status === 401)).toHaveLength(5);
  expect(results.filter((result) => result.status === 429)).toHaveLength(5);
});
it("enforces Host, Origin, session and security headers", async () => {
  const f = await fixture();
  await f.start();
  expect((await f.call("/", { host: "evil.test" })).status).toBe(421);
  for (const origin of [null, "http://evil.test"])
    expect(
      (await f.call("/api/login", { method: "POST", origin, data: { passcode: "secret" } })).status,
    ).toBe(403);
  for (const path of ["/api/ping", "/api/events", "/api/unknown"])
    expect((await f.call(path)).status).toBe(401);
  expect(
    (await f.call("/api/login", { method: "POST", data: { passcode: "x".repeat(1024 * 1024) } }))
      .status,
  ).toBe(413);
  const { token } = await f.login();
  expect(
    (
      await f.call("/api/invoke", {
        method: "POST",
        token,
        data: { channel: "settings:get", args: ["x".repeat(1024 * 1024)] },
      })
    ).status,
  ).toBe(413);
  const response = await f.call("/");
  expect(response.status).toBe(200);
  expect(response.headers).toMatchObject({
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cache-control": "no-store",
  });
  expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
  expect(response.headers["access-control-allow-origin"]).toBeUndefined();
});
it("dispatches registered safe actions, blocks all other channels, and strips settings secrets", async () => {
  const f = await fixture();
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  const desktopResult = await f.invoke("agents:save", { name: "a" });
  expect(await invoke("agents:save", [{ name: "a" }])).toEqual(desktopResult);
  expect(await invoke("agents:save", [{}, "replacement"])).toEqual({
    ok: false,
    code: "desktopOnly",
  });
  expect(f.save).toHaveBeenCalledTimes(2);
  expect(await invoke("agents:save", [])).toEqual({ ok: false, code: "invalid" });
  expect(await invoke("agents:save", [{}, "secret", "extra"])).toEqual({
    ok: false,
    code: "invalid",
  });
  for (const channel of [
    "claude:login",
    "claude:cancelLogin",
    "claude:saveToken",
    "claude:removeToken",
    "codex:login",
    "codex:cancelLogin",
    "codex:logout",
    "gemini:save",
    "gemini:remove",
    "settings:chooseCliPath",
    "settings:resetCliPath",
    "agents:addContextFiles",
    "projects:addContextFiles",
    "profile:export",
    "agents:export",
    "sessions:export",
    "settings:openDataFolder",
    "settings:openReleases",
    "links:open",
    "claude:openInstallGuide",
    "codex:openInstallGuide",
    "gemini:openInstallGuide",
    "gemini:openKeyPage",
    "agents:pickImport",
    "agents:chooseKnowledgeBase",
    "schedules:chooseFolder",
    "share:start",
    "share:stop",
    "share:status",
    "browserAccess:get",
    "browserAccess:set",
    "browserAccess:newPasscode",
    "browserAccess:createLink",
    "browserAccess:revealPasscode",
    "unknown:channel",
  ]) {
    expect(BROWSER_CHANNELS.has(channel)).toBe(false);
    expect(await invoke(channel, [])).toEqual({ ok: false, code: "desktopOnly" });
  }
  for (const channel of [
    "settings:get",
    "settings:info",
    "claude:status",
    "codex:status",
    "gemini:status",
    "agents:list",
  ]) {
    const result = await invoke(channel, []);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /SECRET|\/secret\/path|passcode|accessToken|apiKey|oauth/i,
    );
  }
});

it("preserves an existing key in the real agent store and never returns it", async () => {
  const f = await fixture(),
    keychain = fakeKeychain(),
    store = new AgentFileStore(f.root, keychain);
  await store.initialize();
  const agent = await store.save(draft(), "existing-secret");
  registerAgentHandlers(f.ipc, f.contents, store, { window: {} as never, dialog: {} as never });
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  const update = agentInput(agent);
  update.identity.name = "Updated";
  expect(await invoke("agents:save", [update, "replacement-secret"])).toEqual({
    ok: false,
    code: "desktopOnly",
  });
  expect((await invoke("agents:save", [update, null])).ok).toBe(true);
  expect([...keychain.set.mock.calls].map((call) => call[1])).toEqual(["existing-secret"]);
  const list = await invoke("agents:list", []);
  expect(list.ok).toBe(true);
  expect(JSON.stringify(list)).not.toMatch(/existing-secret|replacement-secret/);
  expect(valueOf<SavedAgent[]>(list)[0].hasApiKey).toBe(true);
});
it("protects agent paths and headers over HTTP while desktop IPC can change them", async () => {
  const f = await fixture(),
    store = new AgentFileStore(f.root, fakeKeychain());
  await store.initialize();
  const initial = draft();
  initial.tools.files = { enabled: true, directory: "/original/files" };
  initial.tools.custom = [
    {
      id: "script",
      type: "script",
      name: "script",
      description: "Script",
      path: "/original/script",
      args: [],
    },
    { id: "file", type: "file", name: "file", description: "File", path: "/original/file" },
    {
      id: "http",
      type: "http",
      name: "http",
      description: "HTTP",
      url: "https://example.com/?key=private-query",
      method: "GET",
      headers: [{ name: "Authorization", value: "super-secret-header" }],
    },
  ];
  let agent = await store.save(initial);
  agent = await store.updateContextFiles(agent.id, async () => ["/original/context"]);
  agent = await store.setKnowledgeBase(agent.id, "/original/knowledge");
  const historical = agentInput(agent);
  historical.tools.custom[2].description = "Updated HTTP tool";
  await store.save(historical);
  agent = (await store.get(agent.id))!;
  registerAgentHandlers(f.ipc, f.contents, store, { window: {} as never, dialog: {} as never });
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  const changes: ((agent: SavedAgent) => void)[] = [
    (agent) => {
      agent.contextFiles = ["/changed"];
    },
    (agent) => {
      agent.knowledgeBase = { folder: "/changed" };
    },
    (agent) => {
      agent.tools.files.directory = "/changed";
    },
    (agent) => {
      customTool(agent, 0, "script").path = "/changed";
    },
    (agent) => {
      customTool(agent, 0, "script").args = ["changed"];
    },
    (agent) => {
      customTool(agent, 1, "file").path = "/changed";
    },
    (agent) => {
      customTool(agent, 2, "http").method = "POST";
    },
    (agent) => {
      customTool(agent, 2, "http").headers[0].name = "Changed";
    },
    (agent) => {
      customTool(agent, 2, "http").headers[0].value = "changed";
    },
  ];
  for (const change of changes) {
    const edited = structuredClone(agent);
    change(edited);
    expect(await invoke("agents:save", [edited])).toEqual({ ok: false, code: "desktopOnly" });
    expect(await store.get(agent.id)).toEqual(agent);
  }
  const newPath = draft("New");
  newPath.tools.files.directory = "/new";
  expect(await invoke("agents:save", [newPath])).toEqual({ ok: false, code: "desktopOnly" });
  for (const extra of [{ contextFiles: ["/new"] }, { knowledgeBase: { folder: "/new" } }])
    expect(await invoke("agents:save", [{ ...draft("New"), ...extra }])).toEqual({
      ok: false,
      code: "desktopOnly",
    });
  for (const tool of initial.tools.custom) {
    const fresh = draft("New");
    fresh.tools.custom = [structuredClone(tool)];
    expect(await invoke("agents:save", [fresh])).toEqual({ ok: false, code: "desktopOnly" });
  }
  const list = await invoke("agents:list", []);
  expect(JSON.stringify(list)).not.toContain("super-secret-header");
  const masked = agentInput(valueOf<SavedAgent[]>(list)[0]);
  expect(customTool(masked, 2, "http").headers[0].value).toBe("••••");
  expect(customTool(masked, 2, "http").url).toBe("https://example.com/?key=••••");
  const changedUrl = structuredClone(masked);
  customTool(changedUrl, 2, "http").url = "https://evil.example/?key=••••";
  expect(await invoke("agents:save", [changedUrl])).toEqual({ ok: false, code: "desktopOnly" });
  expect((await store.get(agent.id))?.tools.custom[2]).toMatchObject({
    url: "https://example.com/?key=private-query",
    headers: [{ value: "super-secret-header" }],
  });
  masked.identity.name = "Renamed";
  const saved = await invoke("agents:save", [masked]);
  expect(saved.ok).toBe(true);
  expect(JSON.stringify(saved)).not.toContain("super-secret-header");
  agent = (await store.get(agent.id))!;
  expect(agent.identity.name).toBe("Renamed");
  expect(customTool(agent, 2, "http").headers[0].value).toBe("super-secret-header");
  const versions = await invoke("agents:versions", [agent.id]);
  expect(versions.ok).toBe(true);
  expect(JSON.stringify(versions)).not.toContain("super-secret-header");
  for (const version of valueOf<VersionList>(versions).versions) {
    const detail = await invoke("agents:version", [agent.id, version.file]);
    expect(detail.ok).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("super-secret-header");
  }
  for (const channel of ["agents:restore", "agents:import", "agents:previewImport"])
    expect(await invoke(channel, [])).toEqual({ ok: false, code: "desktopOnly" });
  const desktop = agentInput(agent);
  desktop.tools.files.directory = "/desktop/files";
  customTool(desktop, 0, "script").path = "/desktop/script";
  customTool(desktop, 0, "script").args = ["desktop"];
  customTool(desktop, 1, "file").path = "/desktop/file";
  customTool(desktop, 2, "http").headers[0].value = "desktop-secret";
  expect((await f.invoke("agents:save", desktop, "desktop-key")).ok).toBe(true);
  const updated = (await store.get(agent.id))!;
  expect(updated.tools).toEqual(desktop.tools);
  expect(
    (await f.invoke("agents:restore", agent.id, valueOf<VersionList>(versions).versions[0].file))
      .ok,
  ).toBe(true);
});
it("streams authenticated broadcasts and events from browser session sends and removes disconnected clients", async () => {
  const f = await fixture();
  registerSessionHandlers(
    f.ipc,
    f.contents,
    {} as never,
    {
      stop: () => {},
      busy: () => false,
      test: async () => ({ text: "", prompt: "" }),
      stopTest: async () => {},
      updateMemory: async () => ({ outcome: "nothing" }),
      send: async (id, _input, emit) => {
        emit({ type: "started", sessionId: id as string });
        return { sessionId: id as string };
      },
    },
    (channel, payload) => {
      f.contents.send(channel, payload);
      f.server.broadcast(channel, payload);
    },
  );
  await f.start();
  const { token } = await f.login();
  const port = f.server.port();
  const req = request({
    hostname: "127.0.0.1",
    port,
    path: "/api/events",
    headers: { authorization: `Bearer ${token}` },
  });
  let streamData = "";
  const data = new Promise<string>((resolve, reject) => {
    req.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        text += chunk;
        streamData = text;
        if (text.includes("agentTests:progress") && text.includes("sessions:event")) resolve(text);
      });
    });
    req.on("error", reject);
  });
  req.end();
  await vi.waitFor(() => expect(f.server.streamCount()).toBe(1));
  f.server.broadcast("agentTests:progress", { total: 1 });
  expect(
    (
      await f.call("/api/invoke", {
        method: "POST",
        token,
        data: { channel: "sessions:send", args: ["one", {}] },
      })
    ).body.ok,
  ).toBe(true);
  expect(await data).toContain('"sessionId":"one"');
  await f.invoke("sessions:send", "desktop", {});
  expect(f.contents.send).toHaveBeenCalledWith("sessions:event", {
    type: "started",
    sessionId: "desktop",
  });
  await vi.waitFor(() => expect(streamData).toContain('"sessionId":"desktop"'));
  req.destroy();
  await vi.waitFor(() => expect(f.server.streamCount()).toBe(0));
});

it("keeps the manager running after launch and enable failures", async () => {
  const f = await fixture();
  await f.settings.setBrowserAccess({
    enabled: true,
    network: "local",
    port: 3210,
    passcode: "a".repeat(43),
  });
  const error = new Error("listen failed");
  const start = vi.spyOn(f.server, "start").mockRejectedValue(error);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(f.manager.start()).resolves.toBeUndefined();
  expect(await f.invoke("browserAccess:get")).toMatchObject({
    ok: true,
    value: { error: "listen failed" },
  });
  const result = await f.invoke("browserAccess:set", { enabled: true });
  expect(result).toMatchObject({ ok: false, code: "storage", message: "listen failed" });
  expect(f.settings.current.browserAccess?.enabled).toBe(false);
  expect(f.contents.send).toHaveBeenCalledWith(
    "browserAccess:changed",
    expect.objectContaining({ enabled: false, error: "listen failed" }),
  );
  start.mockRestore();
  log.mockRestore();
});

it("rejects rebinding hosts in LAN mode before counting login failures", async () => {
  const f = await fixture();
  await f.server.start({ network: "lan", port: 0, passcode: "secret" });
  for (let i = 0; i < 7; i++) {
    expect(
      (
        await f.call("/api/login", {
          method: "POST",
          host: `evil.example:${f.server.port()}`,
          data: { passcode: "bad" },
        })
      ).status,
    ).toBe(421);
  }
  expect((await f.call("/", { host: `evil.example:${f.server.port()}` })).status).toBe(421);
  expect((await f.call("/", { origin: "http://evil.example" })).status).toBe(403);
  expect((await f.login()).status).toBe(200);
});

it("restores undefined arguments and rejects malformed index lists", async () => {
  const f = await fixture();
  const handle = storageHandler(f.ipc, f.contents);
  handle("templates:save", 2, async (...args) =>
    args.map((arg) => (arg === undefined ? "undefined" : arg)),
  );
  await f.start();
  const { token } = await f.login();
  const invoke = (undefinedArgs: unknown) =>
    f.call("/api/invoke", {
      method: "POST",
      token,
      data: { channel: "templates:save", args: [{ name: "test" }, null], undefinedArgs },
    });
  expect((await invoke([1])).body).toEqual({ ok: true, value: [{ name: "test" }, "undefined"] });
  for (const indexes of [[0], [2], [1, 1], ["1"]])
    expect((await invoke(indexes)).body).toEqual({ ok: false, code: "invalid" });
});

it("drops a stalled event stream once its buffered writes exceed the limit", async () => {
  const f = await fixture();
  await f.start();
  const { token } = await f.login();
  const req = request({
    hostname: "127.0.0.1",
    port: f.server.port(),
    path: "/api/events",
    headers: { authorization: `Bearer ${token}` },
  });
  req.on("response", (res) => res.pause());
  req.end();
  await vi.waitFor(() => expect(f.server.streamCount()).toBe(1));
  const large = "x".repeat(1024 * 1024 + 1);
  for (let i = 0; i < 20 && f.server.streamCount(); i++)
    f.server.broadcast("sessions:event", large);
  expect(f.server.streamCount()).toBe(0);
  req.destroy();
});

it("creates a real template with an undefined optional id over HTTP like IPC", async () => {
  const f = await fixture();
  const store = new TemplateFileStore(f.root);
  await store.initialize();
  registerTemplateHandlers(f.ipc, f.contents, store);
  const desktop = await f.invoke("templates:save", { name: "Desktop", text: "same" }, undefined);
  await f.start();
  const { token } = await f.login();
  const web = await f.call("/api/invoke", {
    method: "POST",
    token,
    data: {
      channel: "templates:save",
      args: [{ name: "Browser", text: "same" }, null],
      undefinedArgs: [1],
    },
  });
  expect(desktop).toMatchObject({ ok: true, value: { name: "Desktop", text: "same" } });
  expect(web.body).toMatchObject({ ok: true, value: { name: "Browser", text: "same" } });
  expect(await store.list()).toHaveLength(2);
});

it("migrates passcodes, keeps them out of exports, and restores them after restart", async () => {
  const f = await fixture(),
    secret = "A".repeat(43),
    keychain = fakeKeychain();
  await writeFile(
    join(f.root, "settings.json"),
    JSON.stringify({
      browserAccess: { enabled: false, network: "local", port: 3210, passcode: secret },
    }),
  );
  const store = new SettingsFileStore(f.root, keychain);
  await store.initialize();
  expect(await store.getPasscode()).toBe(secret);
  expect(await readFile(join(f.root, "settings.json"), "utf8")).not.toContain(secret);
  expect(await keychain.get("browser-access:passcode")).toBe(secret);
  const restarted = new SettingsFileStore(f.root, keychain);
  await restarted.initialize();
  expect(await restarted.getPasscode()).toBe(secret);
  const unavailable = fakeKeychain();
  unavailable.available.mockResolvedValue(false);
  const fallback = new SettingsFileStore(f.root, unavailable);
  await fallback.initialize();
  await fallback.setPasscode(secret);
  expect((await stat(join(f.root, "browser-access-passcode"))).mode & 0o777).toBe(0o600);
  const again = new SettingsFileStore(f.root, unavailable);
  await again.initialize();
  expect(await again.getPasscode()).toBe(secret);
  const exportRoot = await mkdtemp(join(tmpdir(), "loom-export-test-"));
  roots.push(exportRoot);
  const zip = join(exportRoot, "export.zip");
  await exportProfileData(f.root, zip);
  const archive = await readFile(zip);
  let offset = 0;
  const names: string[] = [];
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const compressed = archive.readUInt32LE(offset + 18),
      nameLength = archive.readUInt16LE(offset + 26),
      extra = archive.readUInt16LE(offset + 28);
    const name = archive.subarray(offset + 30, offset + 30 + nameLength).toString();
    names.push(name);
    const start = offset + 30 + nameLength + extra;
    expect(inflateRawSync(archive.subarray(start, start + compressed)).toString()).not.toContain(
      secret,
    );
    offset = start + compressed;
  }
  expect(names).toContain("settings.json");
  expect(names).not.toContain("browser-access-passcode");
});
it("requires bearer authentication and ignores cookies", async () => {
  const f = await fixture();
  await f.start();
  const { token } = await f.login();
  for (const path of ["/api/ping", "/api/events"]) {
    expect((await f.call(path)).status).toBe(401);
    expect((await f.call(path, { token: "wrong" })).status).toBe(401);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: f.server.port(),
          path,
          headers: { cookie: `loom_session=${token}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(401);
  }
});
it("uses expiring single-use links and counts failed codes against the rate limit", async () => {
  const f = await fixture();
  await f.invoke("browserAccess:set", { enabled: true });
  const getCode = async () => {
    const result = await f.invoke("browserAccess:createLink");
    expect(result.ok).toBe(true);
    return new URL(valueOf<{ link: string }>(result).link).hash.slice(6);
  };
  const exchange = (code: string) => f.call("/api/login", { method: "POST", data: { code } });
  const code = await getCode();
  expect((await exchange(code)).status).toBe(200);
  expect((await exchange(code)).status).toBe(401);
  const expired = await getCode();
  f.advance(600_000);
  expect((await exchange(expired)).status).toBe(401);
  const rotated = await getCode();
  await f.invoke("browserAccess:newPasscode");
  expect((await exchange(rotated)).status).toBe(401);
  expect((await exchange("bad")).status).toBe(401);
  expect((await exchange("bad")).status).toBe(401);
  expect((await exchange("bad")).status).toBe(401);
  expect((await exchange("bad")).status).toBe(429);
});

it("protects project paths over HTTP while desktop updates remain available", async () => {
  const f = await fixture(),
    store = new ProjectFileStore(f.root, async () => true);
  await store.initialize();
  const initial = { type: "code" as const, name: "App", localPath: "/original" };
  const project = await store.create(initial);
  await store.updateContextFiles(project.id, async () => ["/context"]);
  registerProjectHandlers(f.ipc, f.contents, store, { window: {} as never, dialog: {} as never });
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  expect(await invoke("projects:create", [initial])).toEqual({ ok: false, code: "desktopOnly" });
  for (const update of [
    { ...initial, localPath: "/changed" },
    { ...initial, contextFiles: ["/changed"] },
  ]) {
    expect(await invoke("projects:update", [project.id, update])).toEqual({
      ok: false,
      code: "desktopOnly",
    });
  }
  expect((await store.get(project.id))?.localPath).toBe("/original");
  expect(
    await invoke("projects:update", [project.id, { ...initial, name: "Renamed" }]),
  ).toMatchObject({ ok: true });
  expect(
    await f.invoke("projects:update", project.id, { ...initial, localPath: "/desktop" }),
  ).toMatchObject({ ok: true });
  expect((await store.get(project.id))?.localPath).toBe("/desktop");
});

it("protects schedule paths and webhook credentials over HTTP", async () => {
  const f = await fixture();
  const projects = new ProjectFileStore(f.root, async () => true);
  await projects.initialize();
  const project = await projects.create({ type: "code", name: "Project", localPath: f.root });
  const store = new ScheduleFileStore(f.root, { projects, keychain: fakeKeychain() });
  await store.initialize();
  const original = {
    ...scheduleInput(),
    projectId: project.id,
    trigger: { kind: "watch", folder: f.root },
    output: {
      file: "out.txt",
      webhook: { url: "https://example.com/hook?token=private", secret: "private-secret" },
    },
  };
  const saved = await store.create(original);
  registerScheduleHandlers(f.ipc, f.contents, store, {
    runNow: async () => ({ ok: true }),
    skipNext: async () => ({ ok: true, slot: "x" }),
    status: async () => ({ running: false }),
  });
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  expect(await invoke("schedules:create", [original])).toEqual({ ok: false, code: "desktopOnly" });
  const input = {
    ...original,
    output: { file: "out.txt", webhook: { url: "https://masked.invalid/" } },
  };
  for (const changed of [
    { ...input, trigger: { kind: "watch", folder: "/changed" } },
    { ...input, output: { ...input.output, file: "changed.txt" } },
    { ...input, output: { ...input.output, webhook: { url: "https://example.com/changed" } } },
    {
      ...input,
      output: { ...input.output, webhook: { url: "https://masked.invalid/", secret: "changed" } },
    },
  ]) {
    expect(await invoke("schedules:update", [saved.id, changed])).toEqual({
      ok: false,
      code: "desktopOnly",
    });
    expect(await store.get(saved.id)).toEqual(saved);
  }
  for (const response of [
    await invoke("schedules:list", []),
    await invoke("schedules:update", [saved.id, { ...input, name: "Renamed" }]),
    await invoke("schedules:setEnabled", [saved.id, false]),
  ]) {
    expect(response.ok).toBe(true);
    expect(JSON.stringify(response)).not.toMatch(/private-secret|token=private/);
  }
  expect(
    await f.invoke("schedules:update", saved.id, {
      ...original,
      output: { file: "other.txt", webhook: { url: "https://example.com/new", secret: "desktop" } },
    }),
  ).toMatchObject({ ok: true });
  expect((await store.get(saved.id))?.output?.file).toBe("other.txt");
});

it("blocks editor escapes over HTTP", async () => {
  const f = await fixture();
  const root = join(f.root, "project");
  await mkdir(root);
  await writeFile(join(f.root, "outside"), "private");
  await symlink(join(f.root, "outside"), join(root, "link"));
  const projects = new ProjectFileStore(f.root, async () => true);
  await projects.initialize();
  const project = await projects.create({ type: "code", name: "Project", localPath: root });
  registerEditorHandlers(f.ipc, f.contents, new ProjectEditorStore(projects));
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  for (const path of ["../outside", "link"]) {
    const read = await invoke("editor:read", [project.id, path]);
    expect(read.ok && valueOf<{ kind: string }>(read).kind === "text").toBe(false);
    const write = await invoke("editor:write", [project.id, path, "changed", "0".repeat(64), true]);
    expect(write.ok && valueOf<{ ok: boolean }>(write).ok === true).toBe(false);
  }
  expect(await readFile(join(f.root, "outside"), "utf8")).toBe("private");
});

it("rejects disk paths as session images and unreferenced attachments over HTTP", async () => {
  const f = await fixture(),
    sessions = new SessionFileStore(f.root);
  await sessions.initialize();
  const base = { agentId: "ada", agentName: "Ada", agentBackend: "claude" as const, text: "Hi" };
  const one = await sessions.create({ ...base, images: [imageInput()] }),
    two = await sessions.create(base);
  const message = one.messages[0];
  if (message.role !== "user" || !message.attachments) throw new Error("missing attachment");
  const file = message.attachments[0].file;
  await mkdir(join(f.root, "sessions", two.id, "attachments"));
  await copyFile(
    join(f.root, "sessions", one.id, "attachments", file),
    join(f.root, "sessions", two.id, "attachments", file),
  );
  registerSessionHandlers(f.ipc, f.contents, sessions, {
    send: async (_id, input) => {
      sessionInput(input);
      return { sessionId: one.id };
    },
    stop: () => {},
    busy: () => false,
    test: async () => ({ text: "", prompt: "" }),
    stopTest: async () => {},
    updateMemory: async () => ({ outcome: "nothing" }),
  });
  await f.start();
  const { token } = await f.login();
  const invoke = async (channel: string, args: unknown[]) =>
    (await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })).body;
  expect(
    await invoke("sessions:send", [
      one.id,
      {
        agentId: "ada",
        text: "Hi",
        images: [{ name: "x", type: "image/png", data: "/etc/passwd" }],
      },
    ]),
  ).toEqual({ ok: false, code: "invalid" });
  expect(await invoke("sessions:attachment", [two.id, file])).toEqual({
    ok: false,
    code: "invalid",
  });
  expect((await invoke("sessions:attachment", [one.id, file])).ok).toBe(true);
});

it("rejects stale browser agent edits after a desktop path change", async () => {
  const f = await fixture(),
    store = new AgentFileStore(f.root, fakeKeychain());
  await store.initialize();
  const original = draft();
  original.tools.files = { enabled: true, directory: "/old" };
  const saved = await store.save(original);
  registerAgentHandlers(f.ipc, f.contents, store, { window: {} as never, dialog: {} as never });
  await f.start();
  const { token } = await f.login();
  const desktop = agentInput(structuredClone(saved));
  desktop.tools.files.directory = "/desktop";
  await f.invoke("agents:save", desktop);
  const stale = agentInput(saved);
  stale.identity.name = "Stale";
  const response = await f.call("/api/invoke", {
    method: "POST",
    token,
    data: { channel: "agents:save", args: [stale] },
  });
  expect(response.body).toEqual({ ok: false, code: "desktopOnly" });
  expect((await store.get(saved.id))?.tools.files.directory).toBe("/desktop");
});

it("masks agent headers and schedule webhook URLs in other browser responses", async () => {
  const f = await fixture();
  const handle = storageHandler(f.ipc, f.contents);
  handle("guardrails:saveAgentRules", 2, async () => ({
    tools: {
      custom: [{ type: "http", headers: [{ name: "Authorization", value: "hidden-header" }] }],
    },
  }));
  handle("guardrails:listHeld", 0, async () => [
    {
      schedule: {
        output: {
          webhook: { url: "https://example.com/?token=hidden-query", secret: "hidden-secret" },
        },
      },
    },
  ]);
  await f.start();
  const { token } = await f.login();
  for (const [channel, args] of [
    ["guardrails:saveAgentRules", ["ada", []]],
    ["guardrails:listHeld", []],
  ] as const) {
    const response = (
      await f.call("/api/invoke", { method: "POST", token, data: { channel, args } })
    ).body;
    expect(response.ok).toBe(true);
    expect(JSON.stringify(response)).not.toMatch(/hidden-header|hidden-query|hidden-secret/);
  }
});

it("enforces absolute session expiry despite activity", async () => {
  const f = await fixture();
  await f.start();
  const { token } = await f.login();
  for (let i = 0; i < 14; i++) {
    f.advance(11 * 60 * 60 * 1000);
    expect((await f.call("/api/ping", { token })).status).toBe(200);
  }
  f.advance(11 * 60 * 60 * 1000);
  expect((await f.call("/api/ping", { token })).status).toBe(200);
  f.advance(3 * 60 * 60 * 1000);
  expect((await f.call("/api/ping", { token })).status).toBe(401);
});

it("rejects empty or missing passcodes", async () => {
  const f = await fixture();
  await f.server.start({ network: "local", port: 0, passcode: "" });
  expect(constantTimePasscode("", "")).toBe(false);
  expect(constantTimePasscode(undefined, "x")).toBe(false);
  const { code } = f.server.createLinkCode();
  for (const data of [{}, { passcode: "" }, { code }])
    expect((await f.call("/api/login", { method: "POST", data })).status).toBe(401);
});

it.each(["directory", "symlink"])(
  "reports a bad passcode %s without breaking settings",
  async (kind) => {
    const f = await fixture();
    const path = join(f.root, "browser-access-passcode");
    if (kind === "directory") await mkdir(path);
    else {
      await writeFile(join(f.root, "target"), "secret");
      await symlink(join(f.root, "target"), path);
    }
    await writeFile(
      join(f.root, "settings.json"),
      JSON.stringify({
        claudePath: "/custom/cli",
        browserAccess: { enabled: true, network: "local", port: 0 },
      }),
    );
    const settings = new SettingsFileStore(f.root, fakeKeychain());
    await settings.initialize();
    expect(settings.loadFailed).toBe(false);
    expect((await settings.get()).claudePath).toBe("/custom/cli");
    await settings.setTheme("dark");
    const manager = registerBrowserAccessHandlers(f.ipc, f.contents, settings, f.server);
    await manager.start();
    expect(valueOf<{ error?: string }>(await f.invoke("browserAccess:get")).error).toBeTruthy();
    expect(f.server.port()).toBe(0);
  },
);

it("keeps an agent key separate from the browser passcode through deletion", async () => {
  const f = await fixture(),
    keychain = fakeKeychain(),
    agents = new AgentFileStore(f.root, keychain);
  await agents.initialize();
  const agent = await agents.save(draft("Browser Access Passcode"), "agent-secret");
  expect(agent.id).toBe("browser-access-passcode");
  const settings = new SettingsFileStore(f.root, keychain);
  await settings.initialize();
  expect(await settings.getPasscode()).toBeUndefined();
  await settings.setPasscode("browser-secret");
  expect(await keychain.get(agent.id)).toBe("agent-secret");
  await agents.delete(agent.id);
  expect(await keychain.get("browser-access:passcode")).toBe("browser-secret");
});

it("migrates an unclaimed legacy keychain passcode", async () => {
  const f = await fixture(),
    keychain = fakeKeychain();
  await keychain.set("browser-access-passcode", "legacy");
  const settings = new SettingsFileStore(f.root, keychain);
  await settings.initialize();
  expect(await settings.getPasscode()).toBe("legacy");
  expect(await keychain.get("browser-access:passcode")).toBe("legacy");
  expect(await keychain.get("browser-access-passcode")).toBeUndefined();
});
