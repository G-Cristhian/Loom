import { afterEach, expect, it, vi } from "vitest";
import type { ExecFileException } from "node:child_process";
import fs from "node:fs/promises";
import { delimiter, join } from "node:path";
import { onPath } from "../src/command-path.js";
import { codexFixture, privateOutput } from "./codex-fixtures.js";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const fallbackFolders = (home: string) => [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
const childPath = (f: ReturnType<typeof codexFixture>) => ["/fake/bin", ...fallbackFolders(f.home)].join(delimiter);

function reply(f: ReturnType<typeof codexFixture>, output: string, error: ExecFileException | null = null, stdout = "") {
  f.execute.mockImplementation((_cmd, _args, _options, callback) => {
    callback(error, stdout, output);
    return { stdin: null };
  });
}

it.each([
  ["Logged in using ChatGPT", "chatgpt"],
  ["Warning: fixture warning\nLogged in using ChatGPT", "chatgpt"],
  [privateOutput, "apiKey"], ["Warning: fixture warning\n" + privateOutput, "apiKey"],
  ["unrecognized text", undefined], ["", undefined],
] as const)("uses exit zero and only returns the method from status case %#", async (output, method) => {
  const f = codexFixture();
  reply(f, output);
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, ...(method ? { method } : {}) });
});

it("also recognizes status text on stdout", async () => {
  const f = codexFixture();
  reply(f, "", null, "Logged in using ChatGPT");
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, method: "chatgpt" });
});

it("reports signed out despite inherited API key variables", async () => {
  const f = codexFixture();
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false });
});

it.each([
  { code: 1 }, { code: 2 }, { code: "ETIMEDOUT", signal: "SIGKILL" },
  { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, { code: "ENOENT" },
])("ignores even recognized status output on process error %j", async (properties) => {
  const f = codexFixture();
  reply(f, privateOutput, Object.assign(new Error(privateOutput), properties) as ExecFileException);
  expect(await f.cli.status()).toEqual({ installed: properties.code !== "ENOENT", signedIn: false });
});

it("treats a command missing from PATH and fallback folders as not installed without executing anything", async () => {
  const f = codexFixture();
  f.onPath.mockReturnValue(undefined);
  expect(await f.cli.status()).toEqual({ installed: false, signedIn: false });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.onPath).toHaveBeenCalledWith("codex", f.env);
  expect(f.onPath).toHaveBeenLastCalledWith("codex", { ...f.env, PATH: fallbackFolders(f.home).join(delimiter) });
});

it.each([".local/bin"])("finds Codex only in the injected home's %s folder", async (folder) => {
  const f = codexFixture();
  f.env.PATH = join(f.home, "launch-bin");
  const directory = join(f.home, folder);
  await fs.mkdir(directory, { recursive: true });
  const command = join(directory, "codex");
  await fs.writeFile(command, "fake executable fixture", { mode: 0o700 });
  // Only inspect fixture directories, including when the lookup asks about system folders.
  f.onPath.mockImplementation((name, env) => onPath(name, {
    PATH: env!.PATH!.split(delimiter).filter((entry) => entry.startsWith(f.home + "/")).join(delimiter),
  }));
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false });
  expect(f.execute.mock.calls[0][0]).toBe(command);
  const login = f.cli.login();
  expect(f.start.mock.calls[0][0]).toBe(command);
  const expectedPath = [...new Set([f.env.PATH, directory, ...fallbackFolders(f.home)])].join(delimiter);
  expect(f.execute.mock.calls[0][2].env).toEqual({ ...f.env, PATH: expectedPath });
  expect(f.start.mock.calls[0][2].env).toEqual({ ...f.env, PATH: expectedPath });
  f.child.emit("close", 0);
  await login;
});

it.each([0, 1, 2])("searches fallback folders in order starting at available folder %s", async (first) => {
  const f = codexFixture();
  const folders = fallbackFolders(f.home);
  const installed = new Set(folders.slice(first));
  f.onPath.mockImplementation((name, env) => {
    const folder = env!.PATH!.split(delimiter).find((entry) => installed.has(entry));
    return folder ? join(folder, name) : undefined;
  });
  await f.cli.status();
  expect(f.execute.mock.calls[0][0]).toBe(join(folders[first], "codex"));
  expect(f.onPath.mock.calls).toEqual([
    ["codex", f.env], ["codex", { ...f.env, PATH: folders.join(delimiter) }],
  ]);
});

it("prefers PATH over fallback folders and keeps original child PATH entries first without duplicates", async () => {
  const f = codexFixture();
  const folders = fallbackFolders(f.home);
  f.env.PATH = ["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter);
  await f.cli.status();
  const login = f.cli.login();
  expect(f.onPath.mock.calls).toEqual([["codex", f.env], ["codex", f.env]]);
  expect(f.execute.mock.calls[0][0]).toBe("/fake/bin/codex");
  expect(f.start.mock.calls[0][0]).toBe("/fake/bin/codex");
  const expectedPath = ["/launch/bin", folders[2], folders[0], "/fake/bin", folders[1]].join(delimiter);
  expect(f.execute.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.start.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.env.PATH).toBe(["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter));
  f.child.emit("close", 0);
  await login;
});

it.each(["ENOENT", "EACCES"])("handles a synchronous status spawn failure %s", async (code) => {
  const f = codexFixture();
  f.execute.mockImplementation(() => { throw Object.assign(new Error(privateOutput), { code }); });
  expect(await f.cli.status()).toEqual({ installed: code !== "ENOENT", signedIn: false });
});

it("uses fixed status args, bounded output, SIGKILL, no shell and the caller environment", async () => {
  const f = codexFixture();
  await f.cli.status();
  expect(f.execute).toHaveBeenCalledExactlyOnceWith("/fake/bin/codex", ["login", "status"], {
    encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024,
    env: { ...f.env, PATH: childPath(f) },
  }, expect.any(Function));
  expect(f.stdin.end).toHaveBeenCalledWith();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("fixture-claude-token");
});

it("runs browser login with fixed args, ignored stdio and the caller environment", async () => {
  const f = codexFixture();
  const login = f.cli.login();
  expect(f.start).toHaveBeenCalledExactlyOnceWith("/fake/bin/codex", ["login"], {
    shell: false, stdio: "ignore", env: { ...f.env, PATH: childPath(f) },
  });
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("fixture-claude-token");
});

it.each([1, null])("rejects failed login exit %s with a safe storage error", async (code) => {
  const f = codexFixture();
  const login = f.cli.login();
  f.child.emit("close", code);
  await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it.each(["not on PATH", "throw", "error event"])("handles login start failure: %s", async (kind) => {
  const f = codexFixture();
  if (kind === "not on PATH") f.onPath.mockReturnValue(undefined);
  if (kind === "throw") f.start.mockImplementation(() => { throw new Error(privateOutput); });
  const login = f.cli.login();
  if (kind === "error event") f.child.emit("error", new Error(privateOutput));
  await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it("rejects a second login until the first child closes, then allows another", async () => {
  const f = codexFixture();
  const first = f.cli.login();
  await expect(f.cli.login()).rejects.toMatchObject({ code: "invalid" });
  expect(f.start).toHaveBeenCalledTimes(1);
  f.child.emit("close", 0);
  await first;
  const second = f.cli.login();
  f.child.emit("close", 0);
  await second;
  expect(f.start).toHaveBeenCalledTimes(2);
});

it.each(["timeout", "cancel"])("kills a login on %s and rejects an unsuccessful attempt", async (reason) => {
  vi.useFakeTimers();
  const f = codexFixture();
  const login = f.cli.login();
  const rejection = expect(login).rejects.toMatchObject({ code: "storage" });
  if (reason === "timeout") {
    await vi.advanceTimersByTimeAsync(299_999);
    expect(f.child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  } else await f.cli.cancelLogin();
  expect(f.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await expect(f.cli.login()).rejects.toMatchObject({ code: "invalid" });
  f.child.emit("close", reason === "timeout" ? 0 : null);
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
  await f.cli.cancelLogin();
  expect(f.child.kill).toHaveBeenCalledTimes(1);
});

it("accepts a successful login that closes just after cancellation", async () => {
  const f = codexFixture();
  const login = f.cli.login();
  await f.cli.cancelLogin();
  expect(f.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
});

it("sanitizes cancellation failure and keeps the login locked until it closes", async () => {
  const f = codexFixture();
  const login = f.cli.login();
  vi.mocked(f.child.kill).mockImplementationOnce(() => { throw new Error(privateOutput); });
  await expect(f.cli.cancelLogin()).rejects.toMatchObject({ code: "storage", message: "storage" });
  await expect(f.cli.login()).rejects.toMatchObject({ code: "invalid" });
  f.child.emit("close", 1);
  await expect(login).rejects.toMatchObject({ code: "storage" });
});

it("logs no process output and returns none from status or logout", async () => {
  const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
  const f = codexFixture();
  reply(f, privateOutput, null, privateOutput);
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, method: "apiKey" });
  await expect(f.cli.logout()).resolves.toBeUndefined();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it("uses fixed logout arguments, bounded output, no shell and the caller environment", async () => {
  const f = codexFixture();
  reply(f, "");
  await expect(f.cli.logout()).resolves.toBeUndefined();
  expect(f.execute).toHaveBeenCalledExactlyOnceWith("/fake/bin/codex", ["logout"], {
    encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024,
    env: { ...f.env, PATH: childPath(f) },
  }, expect.any(Function));
});

it.each(["nonzero", "timeout", "missing", "throw"])("sanitizes logout failure %s", async (kind) => {
  const f = codexFixture();
  reply(f, privateOutput, Object.assign(new Error(privateOutput), { code: kind === "timeout" ? "ETIMEDOUT" : 1 }));
  if (kind === "missing") f.onPath.mockReturnValue(undefined);
  if (kind === "throw") f.execute.mockImplementation(() => { throw new Error(privateOutput); });
  await expect(f.cli.logout()).rejects.toMatchObject({ code: "storage", message: "storage" });
});
