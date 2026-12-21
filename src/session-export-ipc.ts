import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMain, WebContents, dialog } from "electron";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { SessionFileStore } from "./session-files.js";
import { exportFilename } from "./sessions/session-export.js";
import { sessionId } from "./sessions/session.js";
import { TEMP_PREFIX } from "./safe-directory.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { object } from "./text-validation.js";

export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
export const PDF_TIMEOUT_MS = 30_000;
type PdfWindowConstructor = new (options: BrowserWindowConstructorOptions) => Pick<BrowserWindow, "loadURL" | "webContents" | "destroy" | "isDestroyed">;

async function printPdf(content: string, Window: PdfWindowConstructor): Promise<Buffer> {
  const window = new Window({ show: false, webPreferences: {
    javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "export-pdf",
  } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith("data:") });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new StorageError("storage")); }, PDF_TIMEOUT_MS);
    });
    const print = async () => {
      await window.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(content, "utf8").toString("base64")}`);
      if (timedOut || window.isDestroyed()) throw new StorageError("storage");
      return window.webContents.printToPDF({ printBackground: true });
    };
    return await Promise.race([print(), timeout]);
  } finally {
    clearTimeout(timer);
    if (!window.isDestroyed()) window.destroy();
  }
}

export function registerSessionExportHandler(ipcMain: Pick<IpcMain, "handle">, contents: WebContents, options: {
  sessions: Pick<SessionFileStore, "get">; window: BrowserWindow; dialog: Pick<typeof dialog, "showSaveDialog">;
  BrowserWindow: PdfWindowConstructor; files?: Pick<typeof fs, "writeFile" | "rename" | "rm">;
}): void {
  storageHandler(ipcMain, contents)("sessions:export", 1, async (input) => {
    const { format, content, sessionId: id } = object(input);
    if ((format !== "md" && format !== "html" && format !== "pdf") || typeof content !== "string"
      || Buffer.byteLength(content, "utf8") > MAX_EXPORT_BYTES) throw new StorageError("invalid");
    const session = await options.sessions.get(sessionId(id));
    if (!session) throw new StorageError("invalid");
    const result = await options.dialog.showSaveDialog(options.window, {
      defaultPath: exportFilename(session.agentName, session.createdAt, format),
      filters: [{ name: S.sessions.export.formats[format], extensions: [format] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (result.canceled) return { canceled: true };
    if (!result.filePath) throw new StorageError("storage");
    const data = format === "pdf" ? await printPdf(content, options.BrowserWindow) : content;
    const files = options.files ?? fs;
    // Use the same exclusive temporary-file and rename pattern as SafeDirectory.
    const temporary = join(dirname(result.filePath), `${TEMP_PREFIX}loom-session-export-${randomUUID()}`);
    try {
      await files.writeFile(temporary, data, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await files.rename(temporary, result.filePath);
    } finally { await files.rm(temporary, { force: true }); }
    return { canceled: false };
  });
}
