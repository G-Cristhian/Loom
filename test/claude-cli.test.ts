import { afterEach, expect, it, vi } from "vitest";
import type { ExecFileException } from "node:child_process";
import fs from "node:fs/promises";
import { delimiter, join } from "node:path";
import { onPath } from "../src/command-path.js";
import { validSlugId } from "../src/text-validation.js";
import { deferred } from "./agent-fixtures.js";
import { claudeFixture, fakeToken, tokenAccount } from "./claude-fixtures.js";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const fallbackFolders = (home: string) => [join(home, ".local/bin"), join(home, ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin"];
const childPath = (f: ReturnType<typeof claudeFixture>) => ["/fake/bin", ...fallbackFolders(f.home)].join(delimiter);

function reply(f: ReturnType<typeof claudeFixture>, output: string, error: ExecFileException | null = null) {
  f.execute.mockImplementation((_cmd, _args, _options, callback) => {
    callback(error, output, "private output");
    return { stdin: null };
  });
}

it.each([
  ['{"loggedIn":true}', true], ['{"loggedIn":false}', false], ['{"loggedIn":"true"}', false],
  ['{"loggedIn":1}', false], ['{"authMethod":"oauth","apiProvider":"firstParty"}', false],
  ["null", false], ["true", false], ["[]", false], ["bad JSON", false],
  ['notice\n{"loggedIn":true}', false],
])("uses only the loggedIn boolean in status output %s", async (output, signedIn) => {
  const f = claudeFixture();
  reply(f, output as string);
  expect(await f.cli.status()).toEqual({ installed: true, signedIn, tokenSaved: false });
});

it.each([
  { code: 1 }, { code: 2 }, { code: "ETIMEDOUT", signal: "SIGKILL" },
  { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, { code: "ENOENT" },
])("handles status process errors %j without leaking details", async (properties) => {
  const f = claudeFixture();
  reply(f, '{"loggedIn":true}', Object.assign(new Error(fakeToken), properties) as ExecFileException);
  expect(await f.cli.status()).toEqual({ installed: properties.code !== "ENOENT", signedIn: false, tokenSaved: false });
});

it("treats a command missing from PATH and fallback folders as not installed without executing anything", async () => {
  const f = claudeFixture();
  f.onPath.mockReturnValue(undefined);
  await f.cli.saveToken(fakeToken);
  expect(await f.cli.status()).toEqual({ installed: false, signedIn: false, tokenSaved: true });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.onPath).toHaveBeenCalledWith("claude", f.env);
  expect(f.onPath).toHaveBeenLastCalledWith("claude", { ...f.env, PATH: fallbackFolders(f.home).join(delimiter) });
});

it.each([".local/bin", ".claude/local"])("finds Claude only in the injected home's %s folder", async (folder) => {
  const f = claudeFixture();
  f.env.PATH = join(f.home, "launch-bin");
  const directory = join(f.home, folder);
  await fs.mkdir(directory, { recursive: true });
  const command = join(directory, "claude");
  await fs.writeFile(command, "fake executable fixture", { mode: 0o700 });
  // Only inspect fixture directories, including when the lookup asks about system folders.
  f.onPath.mockImplementation((name, env) => onPath(name, {
    PATH: env!.PATH!.split(delimiter).filter((entry) => entry.startsWith(f.home + "/")).join(delimiter),
  }));
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false, tokenSaved: false });
  expect(f.execute.mock.calls[0][0]).toBe(command);
  const login = f.cli.login();
  expect(f.start.mock.calls[0][0]).toBe(command);
  const expectedPath = [...new Set([f.env.PATH, directory, ...fallbackFolders(f.home)])].join(delimiter);
  expect(f.execute.mock.calls[0][2].env).toEqual({ PATH: expectedPath, KEEP: "kept" });
  expect(f.start.mock.calls[0][2].env).toEqual({ PATH: expectedPath, KEEP: "kept" });
  f.child.emit("close", 0);
  await login;
});

it.each([0, 1, 2, 3])("searches fallback folders in order starting at available folder %s", async (first) => {
  const f = claudeFixture();
  const folders = fallbackFolders(f.home);
  const installed = new Set(folders.slice(first));
  f.onPath.mockImplementation((name, env) => {
    const folder = env!.PATH!.split(delimiter).find((entry) => installed.has(entry));
    return folder ? join(folder, name) : undefined;
  });
  await f.cli.status();
  expect(f.execute.mock.calls[0][0]).toBe(join(folders[first], "claude"));
  expect(f.onPath.mock.calls).toEqual([
    ["claude", f.env], ["claude", { ...f.env, PATH: folders.join(delimiter) }],
  ]);
});

it("prefers PATH over fallback folders and keeps original child PATH entries first without duplicates", async () => {
  const f = claudeFixture();
  const folders = fallbackFolders(f.home);
  f.env.PATH = ["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter);
  await f.cli.status();
  const login = f.cli.login();
  expect(f.onPath.mock.calls).toEqual([["claude", f.env], ["claude", f.env]]);
  expect(f.execute.mock.calls[0][0]).toBe("/fake/bin/claude");
  expect(f.start.mock.calls[0][0]).toBe("/fake/bin/claude");
  const expectedPath = ["/launch/bin", folders[2], folders[0], "/fake/bin", folders[1], folders[3]].join(delimiter);
  expect(f.execute.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.start.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.env.PATH).toBe(["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter));
  f.child.emit("close", 0);
  await login;
});

it.each(["ENOENT", "EACCES"])("handles a synchronous status spawn failure %s", async (code) => {
  const f = claudeFixture();
  f.execute.mockImplementation(() => { throw Object.assign(new Error(fakeToken), { code }); });
  expect(await f.cli.status()).toEqual({ installed: code !== "ENOENT", signedIn: false, tokenSaved: false });
});

it("uses fixed status args, bounded output, SIGKILL, no shell and an isolated environment", async () => {
  const f = claudeFixture();
  await f.cli.status();
  expect(f.execute).toHaveBeenCalledExactlyOnceWith("/fake/bin/claude", ["auth", "status", "--json"], {
    encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024,
    env: { PATH: childPath(f), KEEP: "kept" },
  }, expect.any(Function));
  expect(f.stdin.end).toHaveBeenCalledWith();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("parent-fixture-token");
});

it.each(["missing", "saved", "unavailable", "available failure", "read failure"])("reports tokenSaved with keychain %s", async (condition) => {
  const f = claudeFixture();
  if (condition !== "missing") await f.cli.saveToken(fakeToken);
  if (condition === "unavailable") f.keychain.available.mockResolvedValue(false);
  if (condition === "available failure") f.keychain.available.mockRejectedValue(new Error(fakeToken));
  if (condition === "read failure") f.keychain.get.mockRejectedValue(new Error(fakeToken));
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false, tokenSaved: condition === "saved" });
});

it("checks the CLI while the keychain read is still pending", async () => {
  const f = claudeFixture();
  const saved = deferred<string | undefined>();
  f.keychain.get.mockReturnValue(saved.promise);
  const status = f.cli.status();
  await vi.waitFor(() => expect(f.keychain.get).toHaveBeenCalledWith(tokenAccount));
  expect(f.execute).toHaveBeenCalledOnce();
  saved.resolve(fakeToken);
  expect(await status).toEqual({ installed: true, signedIn: false, tokenSaved: true });
});

it("runs browser login with fixed args, ignored stdio and no inherited OAuth token", async () => {
  const f = claudeFixture();
  const login = f.cli.login();
  expect(f.start).toHaveBeenCalledExactlyOnceWith("/fake/bin/claude", ["auth", "login"], {
    shell: false, stdio: "ignore", env: { PATH: childPath(f), KEEP: "kept" },
  });
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
  expect(f.keychain.get).not.toHaveBeenCalled();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("parent-fixture-token");
});

it.each([1, null])("rejects failed login exit %s with a safe storage error", async (code) => {
  const f = claudeFixture();
  const login = f.cli.login();
  f.child.emit("close", code);
  await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it.each(["not on PATH", "throw", "error event"])("handles login start failure: %s", async (kind) => {
  const f = claudeFixture();
  if (kind === "not on PATH") f.onPath.mockReturnValue(undefined);
  if (kind === "throw") f.start.mockImplementation(() => { throw new Error(fakeToken); });
  const login = f.cli.login();
  if (kind === "error event") f.child.emit("error", new Error(fakeToken));
  await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it("rejects a second login until the first child closes, then allows another", async () => {
  const f = claudeFixture();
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
  const f = claudeFixture();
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
  const f = claudeFixture();
  const login = f.cli.login();
  await f.cli.cancelLogin();
  expect(f.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
});

it("keeps the token account outside the valid agent id namespace", async () => {
  const f = claudeFixture();
  await f.cli.saveToken(fakeToken);
  const account = f.keychain.set.mock.calls[0][0];
  expect(account).toBe("claude:oauth-token");
  expect(validSlugId(account)).toBe(false);
  expect(validSlugId("claude-oauth-token")).toBe(true);
});

it.each([undefined, null, 12, {}, [], "", "wrong-prefix-12345678901234567890", "sk-ant-short", "sk-ant-" + "x".repeat(506),
  "sk-ant-embedded space-123456", "sk-ant-embedded\nnewline-123456", "sk-ant-embedded\u0000control-123", "sk-ant-embedded\u009fcontrol-123",
])("rejects invalid token input %j before any dependency is touched", async (value) => {
  const f = claudeFixture();
  await expect(f.cli.saveToken(value)).rejects.toMatchObject({ code: "invalid" });
  for (const method of Object.values(f.keychain)) expect(method).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  expect(f.onPath).not.toHaveBeenCalled();
});

it.each(["sk-ant-" + "x".repeat(13), "sk-ant-" + "x".repeat(505), "  " + fakeToken + "  "])("stores a trimmed token only in the app-wide keychain account", async (value) => {
  const f = claudeFixture();
  const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
  await expect(f.cli.saveToken(value)).resolves.toBeUndefined();
  expect(f.keychain.set).toHaveBeenCalledExactlyOnceWith(tokenAccount, value.trim());
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it.each(["save", "remove"])("sanitizes keychain failure on %s", async (action) => {
  const f = claudeFixture();
  f.keychain.set.mockRejectedValue(new Error(fakeToken));
  f.keychain.delete.mockRejectedValue(new Error(fakeToken));
  await expect(action === "save" ? f.cli.saveToken(fakeToken) : f.cli.removeToken()).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it("removes a saved or missing token and provides its value only through env()", async () => {
  const f = claudeFixture();
  expect(await f.cli.env()).toEqual({});
  await f.cli.saveToken(fakeToken);
  expect(await f.cli.env()).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: fakeToken });
  await f.cli.removeToken();
  expect(f.keychain.delete).toHaveBeenCalledWith(tokenAccount);
  expect(await f.cli.env()).toEqual({});
  await expect(f.cli.removeToken()).resolves.toBeUndefined();
  f.keychain.get.mockRejectedValue(new Error(fakeToken));
  expect(await f.cli.env()).toEqual({});
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it("does not read unavailable keychains when constructing a future agent environment", async () => {
  const f = claudeFixture();
  await f.cli.saveToken(fakeToken);
  f.keychain.available.mockResolvedValue(false);
  expect(await f.cli.env()).toEqual({});
  expect(f.keychain.get).not.toHaveBeenCalled();
});

it("ignores provider and method fields when loggedIn is true", async () => {
  const f = claudeFixture();
  reply(f, '{"loggedIn":true,"authMethod":null,"apiProvider":"other"}');
  expect((await f.cli.status()).signedIn).toBe(true);
});

it("sanitizes cancellation failure and keeps the login locked until it closes", async () => {
  const f = claudeFixture();
  const login = f.cli.login();
  vi.mocked(f.child.kill).mockImplementationOnce(() => { throw new Error(fakeToken); });
  await expect(f.cli.cancelLogin()).rejects.toMatchObject({ code: "storage", message: "storage" });
  await expect(f.cli.login()).rejects.toMatchObject({ code: "invalid" });
  f.child.emit("close", 1);
  await expect(login).rejects.toMatchObject({ code: "storage" });
});
