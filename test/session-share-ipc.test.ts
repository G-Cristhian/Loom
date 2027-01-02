import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebContents } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { registerSessionShareHandlers } from "../src/session-share-ipc.js";
import { SessionShareError } from "../src/session-share-server.js";
import { SessionFileStore } from "../src/session-files.js";
import { MAX_EXPORT_BYTES } from "../src/sessions/session-export.js";
import { deferred, ipcFixture } from "./agent-fixtures.js";
import { exportSession } from "./session-export-fixtures.js";
import { getShare, shareInput, shareServerFixture } from "./session-share-fixtures.js";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
  vi.restoreAllMocks();
});
function fixture() {
  const ipc = ipcFixture();
  const server = shareServerFixture(
    vi.fn((status) => {
      if (!ipc.contents.isDestroyed()) ipc.contents.send("share:changed", status);
    }),
  );
  stops.push(server.share.stop);
  const sessions = {
    get: vi.fn<SessionFileStore["get"]>(async () => ({
      ...exportSession(),
      id: shareInput.sessionId,
    })),
  };
  const isClosing = vi.fn(() => false);
  registerSessionShareHandlers(ipc.ipcMain, ipc.contents as unknown as WebContents, {
    sessions,
    share: server.share,
    isClosing,
  });
  const start = (changes = {}) => ipc.invoke("share:start", { ...shareInput, ...changes });
  return { ...ipc, ...server, sessions, isClosing, start };
}

it("loads the session title, starts a snapshot, sends changes, reports status and stops", async () => {
  const f = fixture();
  expect(await f.invoke("share:status")).toEqual({ ok: true, value: null });
  const result = await f.start({ title: "Untrusted title" });
  const status = f.share.status()!;
  expect(result).toEqual({ ok: true, value: status });
  expect(status.title).toBe("A conversation");
  expect(f.sessions.get).toHaveBeenCalledExactlyOnceWith(shareInput.sessionId);
  expect(f.contents.send).toHaveBeenLastCalledWith("share:changed", status);
  expect((await getShare(status.url)).body).toBe(shareInput.content);
  expect(await f.invoke("share:status")).toEqual(result);
  expect(await f.invoke("share:stop")).toEqual({ ok: true, value: undefined });
  expect(f.contents.send).toHaveBeenLastCalledWith("share:changed", null);
  expect(await f.invoke("share:status")).toEqual({ ok: true, value: null });
});
it.each(["../escape", "", null, 42])("rejects bad id %j", async (sessionId) => {
  const f = fixture();
  expect(await f.start({ sessionId })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.factory).not.toHaveBeenCalled();
});
it.each([0, 1023, 65536, 8765.5, "8765", null, Infinity])("rejects bad port %j", async (port) => {
  const f = fixture();
  expect(await f.start({ port })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.factory).not.toHaveBeenCalled();
});
it.each([null, 42, {}, []])("rejects non-string content %j", async (content) => {
  const f = fixture();
  expect(await f.start({ content })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
});
it.each(["ascii", "utf8"])("rejects oversized %s content", async (kind) => {
  const f = fixture();
  const content =
    kind === "ascii" ? "x".repeat(MAX_EXPORT_BYTES + 1) : "é".repeat(MAX_EXPORT_BYTES / 2 + 1);
  expect(await f.start({ content })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
});
it.each([1024, 65535])("accepts port boundary %i and exactly MAX_EXPORT_BYTES", async (port) => {
  const f = fixture();
  vi.spyOn(f.share, "start").mockResolvedValue({ ...shareInput, url: "unused", port });
  expect(await f.start({ port, content: "x".repeat(MAX_EXPORT_BYTES) })).toMatchObject({
    ok: true,
  });
});
it("refuses an unknown session using a real temporary store", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-share-ipc-"));
  try {
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const f = fixture();
    f.sessions.get.mockImplementation((id) => sessions.get(id));
    expect(await f.start()).toEqual({ ok: false, code: "invalid" });
    expect(f.factory).not.toHaveBeenCalled();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
it.each(["portInUse", "startFailed"] as const)(
  "preserves the safe %s listen error",
  async (code) => {
    const f = fixture();
    vi.spyOn(f.share, "start").mockRejectedValue(new SessionShareError(code));
    expect(await f.start()).toEqual({ ok: true, value: { error: code } });
  },
);
it("sanitizes unexpected storage failures", async () => {
  const f = fixture();
  f.sessions.get.mockRejectedValue(new Error("private file path"));
  expect(await f.start()).toEqual({ ok: false, code: "storage" });
  expect(f.factory).not.toHaveBeenCalled();
});
it.each(["sender", "frame", "destroyed", "missing", "extra", "null"])(
  "rejects %s requests before loading",
  async (kind) => {
    const f = fixture();
    if (kind === "sender") Object.assign(f.event, { sender: {} });
    if (kind === "frame") Object.assign(f.event, { senderFrame: {} });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    const args =
      kind === "missing"
        ? []
        : kind === "extra"
          ? [shareInput, {}]
          : kind === "null"
            ? [null]
            : [shareInput];
    expect(await f.invoke("share:start", ...args)).toEqual({ ok: false, code: "invalid" });
    expect(f.sessions.get).not.toHaveBeenCalled();
  },
);
it.each(["share:stop", "share:status"])(
  "rejects extra arguments and foreign senders on %s",
  async (channel) => {
    const f = fixture();
    expect(await f.invoke(channel, {})).toEqual({ ok: false, code: "invalid" });
    Object.assign(f.event, { sender: {} });
    expect(await f.invoke(channel)).toEqual({ ok: false, code: "invalid" });
  },
);
it.each(["quit", "window"])("does not start if %s closes during the session read", async (kind) => {
  const f = fixture();
  const pending = deferred<ReturnType<typeof exportSession>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  const result = f.start();
  await vi.waitFor(() => expect(f.sessions.get).toHaveBeenCalled());
  if (kind === "quit") f.isClosing.mockReturnValue(true);
  else f.contents.isDestroyed.mockReturnValue(true);
  pending.resolve(exportSession());
  expect(await result).toEqual({ ok: false, code: "invalid" });
  expect(f.factory).not.toHaveBeenCalled();
});
it("keeps Stop ordered after an in-flight session read", async () => {
  const f = fixture();
  const pending = deferred<ReturnType<typeof exportSession>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  const started = f.start();
  const stopped = f.invoke("share:stop");
  pending.resolve(exportSession());
  await Promise.all([started, stopped]);
  expect(f.share.status()).toBeNull();
  expect(f.servers.every((server) => !server.listening)).toBe(true);
});
