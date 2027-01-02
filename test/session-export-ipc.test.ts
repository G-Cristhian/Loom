import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSessionExportHandler, PDF_TIMEOUT_MS } from "../src/session-export-ipc.js";
import { MAX_EXPORT_BYTES } from "../src/sessions/session-export.js";
import { SessionFileStore } from "../src/session-files.js";
import { StorageError } from "../src/storage-result.js";
import { S } from "../src/strings.js";
import { deferred, ipcFixture } from "./agent-fixtures.js";
import { exportSession, fakePdfWindow } from "./session-export-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-session-export-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
function fixture(realFiles = false) {
  const ipc = ipcFixture();
  const pdf = fakePdfWindow();
  const main = ipc.window;
  const tempDirectories: string[] = [];
  const makeTempDir = vi.fn(async () => {
    const directory = await fs.mkdtemp(join(root, "loom-export-"));
    tempDirectories.push(directory);
    return directory;
  });
  const sessions = { get: vi.fn<SessionFileStore["get"]>(async () => exportSession()) };
  const files = {
    writeFile: vi.fn<typeof fs.writeFile>(async () => {}),
    rename: vi.fn<typeof fs.rename>(async () => {}),
    rm: vi.fn<typeof fs.rm>(async () => {}),
  };
  const target = join(root, "chosen.export");
  ipc.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
  registerSessionExportHandler(ipc.ipcMain, ipc.contents as unknown as WebContents, {
    sessions,
    window: ipc.window,
    dialog: ipc.dialog,
    BrowserWindow: pdf.Window,
    makeTempDir,
    ...(realFiles ? {} : { files }),
  });
  const input = {
    format: "md",
    sessionId: "private-session-id",
    content: "# Conversation\n\nHello café",
  };
  const save = (changes = {}) => ipc.invoke("sessions:export", { ...input, ...changes });
  return {
    ...ipc,
    ...pdf,
    main,
    makeTempDir,
    tempDirectories,
    sessions,
    files,
    target,
    input,
    save,
  };
}

it.each(["md", "html", "pdf"] as const)(
  "cancels %s without creating a PDF window or writing",
  async (format) => {
    const f = fixture();
    f.dialog.showSaveDialog.mockResolvedValue({ canceled: true, filePath: f.target });
    expect(await f.save({ format, agentName: "untrusted name" })).toEqual({
      ok: true,
      value: { canceled: true },
    });
    expect(f.sessions.get).toHaveBeenCalledExactlyOnceWith(f.input.sessionId);
    expect(f.dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith(f.window, {
      defaultPath: `Ada - 2026-01-02.${format}`,
      filters: [{ name: S.sessions.export.formats[format], extensions: [format] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    expect(f.Window.instances).toHaveLength(0);
    expect(f.files.writeFile).not.toHaveBeenCalled();
  },
);
it.each(["md", "html"])(
  "writes %s as UTF-8 via an exclusive sibling temp file and rename",
  async (format) => {
    const f = fixture();
    expect(await f.save({ format })).toEqual({ ok: true, value: { canceled: false } });
    const temporary = String(f.files.writeFile.mock.calls[0][0]);
    expect(dirname(temporary)).toBe(root);
    expect(temporary).not.toBe(f.target);
    expect(f.files.writeFile).toHaveBeenCalledExactlyOnceWith(temporary, f.input.content, {
      encoding: "utf8",
      flag: "wx",
    });
    expect(f.files.rename).toHaveBeenCalledExactlyOnceWith(temporary, f.target);
    expect(f.files.rm).toHaveBeenCalledExactlyOnceWith(temporary, { force: true });
    expect(f.files.writeFile.mock.invocationCallOrder[0]).toBeLessThan(
      f.files.rename.mock.invocationCallOrder[0],
    );
    expect(f.Window.instances).toHaveLength(0);
  },
);
it("prints the HTML in a locked down window, saves the returned bytes and destroys it", async () => {
  const f = fixture();
  const content = "<!doctype html><html><body>café</body></html>";
  f.loadFile.mockImplementationOnce(async (path) => {
    expect(path).toBe(join(f.tempDirectories[0], "export.html"));
    expect(await fs.readFile(path, "utf8")).toBe(content);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    const window = f.Window.instances[0];
    window.destroy.mockImplementationOnce(() => {
      expect(existsSync(path)).toBe(true);
      window.destroyed = true;
    });
  });
  expect(await f.save({ format: "pdf", content })).toEqual({
    ok: true,
    value: { canceled: false },
  });
  const window = f.Window.instances[0];
  expect(window.options).toEqual({
    show: false,
    webPreferences: {
      javascript: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: expect.stringMatching(/^export-pdf-/),
    },
  });
  const path = join(f.tempDirectories[0], "export.html");
  expect(f.loadFile).toHaveBeenCalledExactlyOnceWith(path);
  await expect(fs.stat(f.tempDirectories[0])).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.request.mock.invocationCallOrder[0]).toBeLessThan(
    f.loadFile.mock.invocationCallOrder[0],
  );
  expect(f.request).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
  const listener = f.request.mock.calls[0][0] as (
    details: { url: string },
    callback: (result: { cancel: boolean }) => void,
  ) => void;
  for (const url of [
    "https://example.test/image",
    "http://example.test",
    "file:///tmp/file",
    "blob:example",
    "about:blank",
    "data:text/html,hello",
    pathToFileURL(path).href,
    pathToFileURL(path).href + "?other",
    pathToFileURL(join(dirname(path), "other.html")).href,
  ]) {
    const callback = vi.fn();
    listener({ url }, callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith({
      cancel: url !== pathToFileURL(path).href && !url.startsWith("data:"),
    });
  }
  expect(f.printToPDF).toHaveBeenCalledExactlyOnceWith({ printBackground: true });
  expect(f.files.writeFile).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    Buffer.from("fake PDF bytes"),
    { flag: "wx" },
  );
  expect(f.files.rename).toHaveBeenCalledOnce();
  expect(window.destroy).toHaveBeenCalledOnce();
  expect(f.popup.mock.calls[0][0]({} as never)).toEqual({ action: "deny" });
  for (const eventName of ["will-navigate", "will-redirect"]) {
    const event = { preventDefault: vi.fn() };
    window.events.emit(eventName, event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  }
  const permission = vi.fn();
  f.permissions.mock.calls[0][0]!(window.webContents, "notifications", permission, {} as never);
  expect(permission).toHaveBeenCalledExactlyOnceWith(false);
});
it.each(["load", "print", "write", "rename", "request"])(
  "destroys the PDF window and sanitizes a %s error",
  async (stage) => {
    const f = fixture();
    const error = new Error("private failure details");
    if (stage === "load") f.loadFile.mockRejectedValueOnce(error);
    if (stage === "print") f.printToPDF.mockRejectedValueOnce(error);
    if (stage === "write") f.files.writeFile.mockRejectedValueOnce(error);
    if (stage === "rename") f.files.rename.mockRejectedValueOnce(error);
    if (stage === "request")
      f.request.mockImplementationOnce(() => {
        throw error;
      });
    expect(await f.save({ format: "pdf" })).toEqual({ ok: false, code: "storage" });
    expect(f.Window.instances[0].destroy).toHaveBeenCalledOnce();
    await expect(fs.stat(f.tempDirectories[0])).rejects.toMatchObject({ code: "ENOENT" });
    if (["load", "print", "request"].includes(stage))
      expect(f.files.writeFile).not.toHaveBeenCalled();
    else expect(f.files.rm).toHaveBeenCalledOnce();
  },
);
it.each(["load", "print"])(
  "times out a pending %s after 30 seconds and ignores late completion",
  async (stage) => {
    const f = fixture();
    vi.useFakeTimers();
    const loading = deferred();
    const printing = deferred<Buffer>();
    const started = deferred();
    if (stage === "load")
      f.loadFile.mockImplementationOnce(() => {
        started.resolve();
        return loading.promise;
      });
    else
      f.printToPDF.mockImplementationOnce(() => {
        started.resolve();
        return printing.promise;
      });
    let settled = false;
    const result = f.save({ format: "pdf" }).then((value) => {
      settled = true;
      return value;
    });
    await started.promise;
    await vi.advanceTimersByTimeAsync(PDF_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ ok: false, code: "storage" });
    expect(f.Window.instances[0].destroy).toHaveBeenCalledOnce();
    await expect(fs.stat(f.tempDirectories[0])).rejects.toMatchObject({ code: "ENOENT" });
    loading.resolve();
    printing.resolve(Buffer.from("late PDF"));
    await vi.advanceTimersByTimeAsync(0);
    if (stage === "load") expect(f.printToPDF).not.toHaveBeenCalled();
    expect(f.files.writeFile).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("clears the PDF timeout after success", async () => {
  const f = fixture();
  vi.useFakeTimers();
  expect(await f.save({ format: "pdf" })).toEqual({ ok: true, value: { canceled: false } });
  expect(vi.getTimerCount()).toBe(0);
});
it.each(["ascii", "multibyte"])("refuses more than 20 MiB of %s UTF-8 content", async (kind) => {
  const f = fixture();
  const content =
    kind === "ascii" ? "x".repeat(MAX_EXPORT_BYTES + 1) : "é".repeat(MAX_EXPORT_BYTES / 2 + 1);
  expect(await f.save({ content })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
});
it("accepts content of exactly 20 MiB", async () => {
  const f = fixture();
  f.dialog.showSaveDialog.mockResolvedValue({ canceled: true, filePath: "" });
  expect(await f.save({ content: "x".repeat(MAX_EXPORT_BYTES) })).toEqual({
    ok: true,
    value: { canceled: true },
  });
});
it.each([undefined, null, 42, {}, []])("rejects non-string content %j", async (content) => {
  const f = fixture();
  expect(await f.save({ content })).toEqual({ ok: false, code: "invalid" });
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
});
it.each(["txt", "PDF", "__proto__", "", null])("rejects invalid format %j", async (format) => {
  const f = fixture();
  expect(await f.save({ format })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
});
it.each(["../escape", "", null])("rejects invalid session id %j", async (sessionId) => {
  const f = fixture();
  expect(await f.save({ sessionId })).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
});
it("refuses an unknown session using the real temp-folder store", async () => {
  const f = fixture();
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  f.sessions.get.mockImplementation((id) => sessions.get(id));
  expect(await f.save()).toEqual({ ok: false, code: "invalid" });
  expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
  expect(f.files.writeFile).not.toHaveBeenCalled();
});
it.each(["dialog", "missing-path", "session"])(
  "sanitizes a %s failure before any write",
  async (kind) => {
    const f = fixture();
    if (kind === "dialog")
      f.dialog.showSaveDialog.mockRejectedValueOnce(new Error("private dialog details"));
    if (kind === "missing-path")
      f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "" });
    if (kind === "session") f.sessions.get.mockRejectedValueOnce(new StorageError("storage"));
    expect(await f.save()).toEqual({ ok: false, code: "storage" });
    expect(f.Window.instances).toHaveLength(0);
    expect(f.files.writeFile).not.toHaveBeenCalled();
  },
);
it.each(["sender", "frame", "destroyed", "missing", "extra", "null"])(
  "rejects %s IPC requests before reading a session",
  async (kind) => {
    const f = fixture();
    if (kind === "sender") Object.assign(f.event, { sender: {} });
    if (kind === "frame") Object.assign(f.event, { senderFrame: {} });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    const args =
      kind === "missing"
        ? []
        : kind === "extra"
          ? [f.input, {}]
          : kind === "null"
            ? [null]
            : [f.input];
    expect(await f.invoke("sessions:export", ...args)).toEqual({ ok: false, code: "invalid" });
    expect(f.sessions.get).not.toHaveBeenCalled();
    expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
  },
);
it.each(["md", "html", "pdf"])(
  "atomically replaces a real temp-folder %s file with the exported bytes",
  async (format) => {
    const f = fixture(true);
    await fs.writeFile(f.target, "old file");
    expect(await f.save({ format })).toEqual({ ok: true, value: { canceled: false } });
    expect(await fs.readFile(f.target)).toEqual(
      Buffer.from(format === "pdf" ? "fake PDF bytes" : f.input.content),
    );
    expect(await fs.readdir(root)).toEqual(["chosen.export"]);
  },
);
it.each(["write", "rename"])(
  "preserves the existing export and removes the temp file after a real %s failure",
  async (stage) => {
    const f = fixture(true);
    await fs.writeFile(f.target, "old file");
    if (stage === "rename")
      vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private rename failure"));
    else {
      const write = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
        await write(...args);
        throw new Error("partial write");
      });
    }
    expect(await f.save()).toEqual({ ok: false, code: "storage" });
    expect(await fs.readFile(f.target, "utf8")).toBe("old file");
    expect(await fs.readdir(root)).toEqual(["chosen.export"]);
  },
);
it("loads more than 2 MiB of HTML unchanged from the private temp file", async () => {
  const f = fixture();
  const content = "<!doctype html><p>" + "é".repeat(2 * 1024 * 1024) + "</p>";
  f.loadFile.mockImplementationOnce(async (path) => {
    expect(path).toBe(join(f.tempDirectories[0], "export.html"));
    expect(await fs.readFile(path, "utf8")).toBe(content);
  });
  expect(await f.save({ format: "pdf", content })).toEqual({
    ok: true,
    value: { canceled: false },
  });
  expect(f.loadFile).toHaveBeenCalledOnce();
  await expect(fs.stat(f.tempDirectories[0])).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["md", "html", "pdf"])(
  "appends .%s when the chosen path has no extension",
  async (format) => {
    const f = fixture(true);
    const path = join(root, "chosen");
    f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path });
    expect(await f.save({ format })).toEqual({ ok: true, value: { canceled: false } });
    expect(await fs.readFile(`${path}.${format}`)).toEqual(
      Buffer.from(format === "pdf" ? "fake PDF bytes" : f.input.content),
    );
    expect(await fs.readdir(root)).toEqual([`chosen.${format}`]);
  },
);
it.each(["md", "html", "pdf"])(
  "lets the umask determine exported %s permissions",
  async (format) => {
    const f = fixture(true);
    expect(await f.save({ format })).toEqual({ ok: true, value: { canceled: false } });
    expect((await fs.stat(f.target)).mode & 0o777).toBe(0o666 & ~process.umask());
  },
);
it.each(["load", "print"])(
  "destroys all hidden windows when the main window closes during %s",
  async (stage) => {
    const f = fixture();
    const started = deferred();
    const loading = deferred();
    const printing = deferred<Buffer>();
    let count = 0;
    const entered = () => {
      if (++count === 2) started.resolve();
    };
    if (stage === "load")
      f.loadFile.mockImplementation(() => {
        entered();
        return loading.promise;
      });
    else
      f.printToPDF.mockImplementation(() => {
        entered();
        return printing.promise;
      });
    const results = Promise.all([f.save({ format: "pdf" }), f.save({ format: "pdf" })]);
    await started.promise;
    expect(
      new Set(f.Window.instances.map((window) => window.options.webPreferences!.partition)).size,
    ).toBe(2);
    for (const [index, call] of f.request.mock.calls.entries()) {
      const listener = call[0] as (
        details: { url: string },
        callback: (result: { cancel: boolean }) => void,
      ) => void;
      for (const [other, load] of f.loadFile.mock.calls.entries()) {
        const callback = vi.fn();
        listener({ url: pathToFileURL(load[0]).href }, callback);
        expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: index !== other });
      }
    }
    f.main.emit("closed");
    for (const window of f.Window.instances) expect(window.destroy).toHaveBeenCalledOnce();
    expect(await results).toEqual([
      { ok: false, code: "storage" },
      { ok: false, code: "storage" },
    ]);
    for (const directory of f.tempDirectories)
      await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    loading.resolve();
    printing.resolve(Buffer.from("late PDF"));
    await Promise.resolve();
    expect(f.files.writeFile).not.toHaveBeenCalled();
    if (stage === "load") expect(f.printToPDF).not.toHaveBeenCalled();
  },
);
it("cleans up without opening a hidden window if the main window closes during temp setup", async () => {
  const f = fixture();
  const created = deferred();
  const proceed = deferred();
  const makeTempDir = f.makeTempDir.getMockImplementation()!;
  f.makeTempDir.mockImplementationOnce(async () => {
    const directory = await makeTempDir();
    created.resolve();
    await proceed.promise;
    return directory;
  });
  const result = f.save({ format: "pdf" });
  await created.promise;
  f.main.emit("closed");
  proceed.resolve();
  expect(await result).toEqual({ ok: false, code: "storage" });
  expect(f.Window.instances).toHaveLength(0);
  await expect(fs.stat(f.tempDirectories[0])).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.files.writeFile).not.toHaveBeenCalled();
});
