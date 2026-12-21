import { spawn, execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, extname, isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { looksBinary, readBounded } from "../bounded-file-reader.js";
import { S } from "../strings.js";
import { httpUrl, MAX_TOOL_OUTPUT, TOOL_TIMEOUT_MS, type CustomTool, type ToolResult } from "./custom-tool.js";

export { MAX_TOOL_OUTPUT, TOOL_TIMEOUT_MS } from "./custom-tool.js";
const details = S.tools.custom.details;
type Outcome = Omit<ToolResult, "durationMs">;

/** POSIX tools own a process group. Windows taskkill /T kills descendants too. */
export async function killToolTree(child: Pick<ChildProcess, "pid" | "kill">, platform = process.platform,
  kill = process.kill, execute = execFile): Promise<void> {
  if (child.pid) {
    if (platform !== "win32") {
      try { kill(-child.pid, "SIGKILL"); return; } catch { /* The group may already have exited. */ }
    } else {
      const killed = await new Promise<boolean>((resolve) => {
        try {
          execute("taskkill", ["/PID", String(child.pid), "/T", "/F"],
            { shell: false, windowsHide: true, timeout: 2000 }, (error) => resolve(!error));
        } catch { resolve(false); }
      });
      if (killed) return;
    }
  }
  try { child.kill("SIGKILL"); } catch { /* A missing child is already stopped. */ }
}

/** Includes the note in the byte cap and never splits a UTF-8 character. */
export function capToolOutput(bytes: Buffer, truncated = false): string {
  const note = S.tools.custom.truncated;
  const clipped = truncated || bytes.length > MAX_TOOL_OUTPUT;
  const decoder = new StringDecoder("utf8");
  const decoded = clipped ? decoder.write(bytes.subarray(0, MAX_TOOL_OUTPUT - Buffer.byteLength(note))) : decoder.end(bytes);
  // Invalid UTF-8 can expand into replacement characters. Bound that text too,
  // without encoding and decoding it again or splitting a Unicode character.
  if (Buffer.byteLength(decoded) > MAX_TOOL_OUTPUT - (clipped ? Buffer.byteLength(note) : 0)) {
    let length = 0; let end = 0;
    for (const character of decoded) {
      length += Buffer.byteLength(character);
      if (length > MAX_TOOL_OUTPUT - Buffer.byteLength(note)) break;
      end += character.length;
    }
    return decoded.slice(0, end) + note;
  }
  return decoded + (clipped ? note : "");
}

function collector() {
  const chunks: Buffer[] = []; let length = 0;
  return {
    add(chunk: Buffer | string) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const part = bytes.subarray(0, Math.max(0, MAX_TOOL_OUTPUT + 1 - length));
      if (part.length) chunks.push(Buffer.from(part));
      length += part.length;
    },
    bytes: () => Buffer.concat(chunks, length),
    truncated: () => length > MAX_TOOL_OUTPUT,
  };
}

function fileError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return details.missing;
  if (code === "EACCES" || code === "ENOEXEC") return details.executable;
  return details.failed;
}

export async function executeTool(tool: CustomTool | undefined, input: string | undefined, signal: AbortSignal,
  options: { projectPath?: string; platform?: NodeJS.Platform } = {}): Promise<ToolResult> {
  const started = performance.now();
  const controller = new AbortController();
  let timedOut = false;
  let partial = () => "";
  let cleanup = async () => {};
  const stop = () => controller.abort();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TOOL_TIMEOUT_MS);
  signal.addEventListener("abort", stop, { once: true });
  let release!: (outcome: Outcome) => void;
  const interrupted = new Promise<Outcome>((resolve) => { release = resolve; });
  const abort = () => {
    void cleanup().catch(() => {}).then(() => release({ status: timedOut ? "timeout" : "failed",
      detail: timedOut ? details.timeout : details.stopped, output: partial() }));
  };
  controller.signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) stop();
  const check = () => controller.signal.throwIfAborted();
  async function run(): Promise<Outcome> {
    check();
    if (!tool) return { status: "refused", detail: details.unknown, output: "" };
    if (tool.type === "http") {
      if (!httpUrl(tool.url)) return { status: "refused", detail: details.nonHttp, output: "" };
      const chunks = collector();
      partial = () => capToolOutput(chunks.bytes(), chunks.truncated());
      const headers = new Headers();
      for (const header of tool.headers) headers.append(header.name, header.value);
      // Bytes avoid fetch's automatic text/plain content type for string bodies.
      const body = ["POST", "PUT", "PATCH"].includes(tool.method) && input !== undefined ? Buffer.from(input) : undefined;
      const response = await fetch(tool.url, { method: tool.method, headers, body, signal: controller.signal, redirect: "manual" });
      check();
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location !== null) chunks.add(S.tools.custom.location(location));
      }
      const reader = response.body?.getReader();
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            check();
            if (done) break;
            chunks.add(Buffer.from(value));
            if (chunks.truncated()) {
              void reader.cancel().catch(() => {});
              break;
            }
          }
        } finally { reader.releaseLock(); }
      }
      return { status: "ok", detail: details.http(response.status), output: partial() };
    }
    if (tool.type === "file") {
      const info = await fs.stat(tool.path); check();
      if (!info.isFile()) return { status: "refused", detail: details.unreadable, output: "" };
      const file = await fs.open(tool.path, constants.O_RDONLY | constants.O_NONBLOCK);
      let closed = false;
      const close = () => { if (!closed) { closed = true; void file.close().catch(() => {}); } };
      cleanup = async () => close();
      try {
        check();
        const opened = await file.stat(); check();
        if (!opened.isFile()) return { status: "refused", detail: details.unreadable, output: "" };
        const bytes = await readBounded(file, MAX_TOOL_OUTPUT, opened.size, controller.signal);
        if (looksBinary(bytes)) return { status: "refused", detail: details.binary, output: "" };
        return { status: "ok", detail: details.read, output: capToolOutput(bytes) };
      } finally { close(); }
    }
    const platform = options.platform ?? process.platform;
    if (platform === "win32" && /\.(bat|cmd)$/i.test(tool.path)) {
      return { status: "refused", detail: details.batch, output: "" };
    }
    const resolvedPath = await fs.realpath(tool.path); check();
    // This is a guard against obvious elevation, not a sandbox.
    const elevated = ["sudo", "sudoedit", "doas", "pkexec", "su", "runas"];
    if ([tool.path, resolvedPath].some((path) => elevated.includes(basename(path, extname(path)).toLowerCase()))
      || tool.args.some((arg) => elevated.includes(arg.toLowerCase()))) {
      return { status: "refused", detail: details.elevation, output: "" };
    }
    if (platform === "win32" && /\.(bat|cmd)$/i.test(resolvedPath)) {
      return { status: "refused", detail: details.batch, output: "" };
    }
    let cwd = dirname(tool.path);
    if (options.projectPath && isAbsolute(options.projectPath) && (await fs.stat(options.projectPath).catch(() => undefined))?.isDirectory()) cwd = options.projectPath;
    check();
    return new Promise<Outcome>((resolve) => {
      const stdout = collector(); const stderr = collector();
      partial = () => {
        const error = stderr.bytes();
        return capToolOutput(Buffer.concat([stdout.bytes(), ...(error.length ? [Buffer.from(S.tools.custom.stderr), error] : [])]),
          stdout.truncated() || stderr.truncated());
      };
      const child = spawn(resolvedPath, tool.args, { cwd, env: process.env, shell: false, detached: platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
      cleanup = () => killToolTree(child, platform);
      child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));
      child.on("error", (error) => resolve({ status: "failed", detail: fileError(error), output: partial() }));
      child.on("close", (code) => {
        if (controller.signal.aborted) return;
        resolve({ status: code === null ? "failed" : "ok", detail: code === null ? details.interrupted : details.exit(code), output: partial() });
      });
      // A program can close stdin without reading its input; that is not an execution failure.
      child.stdin.on("error", () => {});
      child.stdout.on("error", () => {}); child.stderr.on("error", () => {});
      child.stdin.end(input);
    });
  }
  try {
    const outcome = await Promise.race([interrupted, run().catch((error): Outcome => {
      let detail = fileError(error);
      if (tool?.type === "http") detail = details.network;
      if (tool?.type === "file" && detail !== details.missing) detail = details.unreadable;
      return { status: "failed", detail, output: partial() };
    })]);
    // An abort may race a stream or process error; its reason takes precedence.
    const result = controller.signal.aborted ? await interrupted : outcome;
    return { ...result, durationMs: Math.max(0, Math.round(performance.now() - started)) };
  } catch { return { status: "failed", detail: details.failed, output: "", durationMs: Math.max(0, Math.round(performance.now() - started)) }; }
  finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    controller.signal.removeEventListener("abort", abort);
  }
}
