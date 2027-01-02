import { afterEach, expect, it, vi } from "vitest";
import type { ExecFileException } from "node:child_process";
import { delimiter, join } from "node:path";
import { codexFixture, privateOutput } from "./cli-fixtures.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const fallbackFolders = (home: string) => [
  join(home, ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];
const childPath = (f: ReturnType<typeof codexFixture>) =>
  ["/fake/bin", ...fallbackFolders(f.home)].join(delimiter);

function childEnv(f: ReturnType<typeof codexFixture>) {
  const { CLAUDE_CODE_OAUTH_TOKEN: _omitted, ...kept } = f.env;
  return { ...kept, PATH: childPath(f) };
}

function reply(
  f: ReturnType<typeof codexFixture>,
  output: string,
  error: ExecFileException | null = null,
  stdout = "",
) {
  f.execute.mockImplementation((_cmd, _args, _options, callback) => {
    callback(error, stdout, output);
    return { stdin: null };
  });
}

it.each([
  ["Logged in using ChatGPT", "chatgpt"],
  ["Warning: fixture warning\nLogged in using ChatGPT", "chatgpt"],
  [privateOutput, "apiKey"],
  ["Warning: fixture warning\n" + privateOutput, "apiKey"],
] as const)(
  "returns only recognised sign-in methods from status case %#",
  async (output, method) => {
    const f = codexFixture();
    reply(f, output);
    expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, method });
  },
);

it("also recognizes status text on stdout", async () => {
  const f = codexFixture();
  reply(f, "", null, "Logged in using ChatGPT");
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, method: "chatgpt" });
});

it("keeps API key variables and CODEX_HOME but removes the Claude token from every child env", async () => {
  const f = codexFixture();
  Object.assign(f.env, {
    OPENAI_API_KEY: "injected-openai-fixture",
    CODEX_API_KEY: "injected-codex-fixture",
    CLAUDE_CODE_OAUTH_TOKEN: "injected-claude-fixture",
  });
  const inherited = { ...f.env };
  await f.cli.status();
  reply(f, "");
  await f.cli.logout();
  const login = f.cli.login();
  const { CLAUDE_CODE_OAUTH_TOKEN: _omitted, ...kept } = inherited;
  const expected = { ...kept, PATH: childPath(f) };
  expect(f.execute.mock.calls.map((call) => call[2].env)).toEqual([expected, expected]);
  expect(f.start.mock.calls[0][2].env).toEqual(expected);
  expect(f.env).toEqual(inherited);
  f.child.emit("close", 0);
  await login;
});

it.each([
  "unrecognized text",
  "",
  "Not logged in",
  "Logged in using ChatGPT\nNot logged in",
  privateOutput + "\nNot logged in",
])("reports signed out for unrecognised or signed-out success output case %#", async (output) => {
  const f = codexFixture();
  reply(f, output);
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false });
});

it("reports Not logged in as signed out on a nonzero exit", async () => {
  const f = codexFixture();
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: false });
});

it.each([
  { code: 1 },
  { code: 2 },
  { code: "ETIMEDOUT", signal: "SIGKILL" },
  { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
  { code: "ENOENT" },
])("ignores even recognized status output on process error %j", async (properties) => {
  const f = codexFixture();
  reply(f, privateOutput, Object.assign(new Error(privateOutput), properties) as ExecFileException);
  expect(await f.cli.status()).toEqual({
    installed: properties.code !== "ENOENT",
    signedIn: false,
  });
});

it("treats a command missing from PATH and fallback folders as not installed without executing anything", async () => {
  const f = codexFixture();
  f.onPath.mockReturnValue(undefined);
  expect(await f.cli.status()).toEqual({ installed: false, signedIn: false });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.onPath).toHaveBeenCalledWith("codex", f.env);
  expect(f.onPath).toHaveBeenLastCalledWith("codex", {
    ...f.env,
    PATH: fallbackFolders(f.home).join(delimiter),
  });
});

it("uses fixed status args, bounded output, SIGKILL, no shell and no inherited Claude token", async () => {
  const f = codexFixture();
  await f.cli.status();
  expect(f.execute).toHaveBeenCalledExactlyOnceWith(
    "/fake/bin/codex",
    ["login", "status"],
    {
      encoding: "utf8",
      shell: false,
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024,
      env: childEnv(f),
    },
    expect.any(Function),
  );
  expect(f.stdin.end).toHaveBeenCalledWith();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("parent-fixture-token");
});

it("runs browser login with fixed args, ignored stdio and no inherited Claude token", async () => {
  const f = codexFixture();
  const login = f.cli.login();
  expect(f.start).toHaveBeenCalledExactlyOnceWith("/fake/bin/codex", ["login"], {
    shell: false,
    stdio: "ignore",
    env: childEnv(f),
  });
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
  expect(f.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("parent-fixture-token");
});

it("logs no process output and returns none from status or logout", async () => {
  const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
  const f = codexFixture();
  reply(f, privateOutput, null, privateOutput);
  expect(await f.cli.status()).toEqual({ installed: true, signedIn: true, method: "apiKey" });
  await expect(f.cli.logout()).resolves.toBeUndefined();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it("uses fixed logout arguments, bounded output, no shell and no inherited Claude token", async () => {
  const f = codexFixture();
  reply(f, "");
  await expect(f.cli.logout()).resolves.toBeUndefined();
  expect(f.execute).toHaveBeenCalledExactlyOnceWith(
    "/fake/bin/codex",
    ["logout"],
    {
      encoding: "utf8",
      shell: false,
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024,
      env: childEnv(f),
    },
    expect.any(Function),
  );
});

it.each(["nonzero", "timeout", "missing", "throw"])("sanitizes logout failure %s", async (kind) => {
  const f = codexFixture();
  reply(
    f,
    privateOutput,
    Object.assign(new Error(privateOutput), { code: kind === "timeout" ? "ETIMEDOUT" : 1 }),
  );
  if (kind === "missing") f.onPath.mockReturnValue(undefined);
  if (kind === "throw")
    f.execute.mockImplementation(() => {
      throw new Error(privateOutput);
    });
  await expect(f.cli.logout()).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it("resolves the child environment asynchronously without a Claude token", async () => {
  const f = codexFixture();
  expect(await f.cli.resolve()).toEqual({ command: "/fake/bin/codex", env: childEnv(f) });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});
