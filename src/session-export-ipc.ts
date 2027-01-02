import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  IpcMain,
  WebContents,
  dialog,
} from "electron";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SessionFileStore } from "./session-files.js";
import { exportFilename, MAX_EXPORT_BYTES } from "./sessions/session-export.js";
import { sessionId } from "./sessions/session.js";
import { TEMP_PREFIX } from "./safe-directory.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { object } from "./text-validation.js";

export const PDF_TIMEOUT_MS = 30_000;
type PdfWindowConstructor = new (
  options: BrowserWindowConstructorOptions,
) => Pick<BrowserWindow, "loadFile" | "webContents" | "destroy" | "isDestroyed">;

async function printPdf(
  content: string,
  Window: PdfWindowConstructor,
  makeTempDir: () => Promise<string>,
  signal: AbortSignal,
): Promise<Buffer> {
  const directory = await makeTempDir();
  let window: InstanceType<PdfWindowConstructor> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    if (signal.aborted) throw new StorageError("storage");
    const path = join(directory, "export.html");
    await fs.writeFile(path, content, { encoding: "utf8", mode: 0o600 });
    if (signal.aborted) throw new StorageError("storage");
    window = new Window({
      show: false,
      webPreferences: {
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: `export-pdf-${randomUUID()}`,
      },
    });
    const exportWindow = window;
    const url = pathToFileURL(path).href;
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: details.url !== url && !details.url.startsWith("data:") });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    const stopped = new Promise<never>((_resolve, reject) => {
      stop = () => {
        if (!exportWindow.isDestroyed()) exportWindow.destroy();
        reject(new StorageError("storage"));
      };
      signal.addEventListener("abort", stop, { once: true });
      timer = setTimeout(stop, PDF_TIMEOUT_MS);
    });
    const print = async () => {
      await exportWindow.loadFile(path);
      if (exportWindow.isDestroyed()) throw new StorageError("storage");
      return exportWindow.webContents.printToPDF({ printBackground: true });
    };
    return await Promise.race([print(), stopped]);
  } finally {
    clearTimeout(timer);
    if (stop) signal.removeEventListener("abort", stop);
    if (window && !window.isDestroyed()) window.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export function registerSessionExportHandler(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  options: {
    sessions: Pick<SessionFileStore, "get">;
    window: BrowserWindow;
    dialog: Pick<typeof dialog, "showSaveDialog">;
    BrowserWindow: PdfWindowConstructor;
    files?: Pick<typeof fs, "writeFile" | "rename" | "rm">;
    makeTempDir?: () => Promise<string>;
  },
): void {
  const closed = new AbortController();
  options.window.once("closed", () => closed.abort());
  storageHandler(ipcMain, contents)("sessions:export", 1, async (input) => {
    const { format, content, sessionId: id } = object(input);
    if (
      (format !== "md" && format !== "html" && format !== "pdf") ||
      typeof content !== "string" ||
      Buffer.byteLength(content, "utf8") > MAX_EXPORT_BYTES
    )
      throw new StorageError("invalid");
    const session = await options.sessions.get(sessionId(id));
    const result = await options.dialog.showSaveDialog(options.window, {
      defaultPath: exportFilename(session.agentName, session.createdAt, format),
      filters: [{ name: S.sessions.export.formats[format], extensions: [format] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    });
    if (result.canceled) return { canceled: true };
    if (!result.filePath) throw new StorageError("storage");
    const path = extname(result.filePath) ? result.filePath : `${result.filePath}.${format}`;
    const data =
      format === "pdf"
        ? await printPdf(
            content,
            options.BrowserWindow,
            options.makeTempDir ?? (() => fs.mkdtemp(join(tmpdir(), "loom-export-"))),
            closed.signal,
          )
        : content;
    const files = options.files ?? fs;
    const temporary = join(dirname(path), `${TEMP_PREFIX}loom-session-export-${randomUUID()}`);
    try {
      await files.writeFile(temporary, data, {
        ...(typeof data === "string" ? { encoding: "utf8" as const } : {}),
        flag: "wx",
      });
      await files.rename(temporary, path);
    } finally {
      await files.rm(temporary, { force: true });
    }
    return { canceled: false };
  });
}
