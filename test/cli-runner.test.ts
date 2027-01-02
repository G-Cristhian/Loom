import { afterEach, expect, it, vi } from "vitest";
import type { ExecFileException } from "node:child_process";
import fs from "node:fs/promises";
import { delimiter, join } from "node:path";
import { onPath } from "../src/command-path.js";
import { createCliRunner } from "../src/cli-runner.js";
import { cliFixture, privateOutput } from "./cli-fixtures.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const fallbackFolders = (home: string) => [
  join(home, ".local/bin"),
  join(home, ".extra/local"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];
function runnerFixture() {
  const f = cliFixture();
  const cli = createCliRunner({
    ...f.options,
    command: "fixture-cli",
    loginArgs: ["login"],
    extraFolders: (home) => [join(home, ".extra/local")],
    omitEnv: ["CLAUDE_CODE_OAUTH_TOKEN"],
  });
  return { ...f, cli };
}

it.each([".local/bin", ".extra/local"])(
  "finds the CLI only in the injected home's %s folder",
  async (folder) => {
    const f = runnerFixture();
    f.env.PATH = join(f.home, "launch-bin");
    const directory = join(f.home, folder);
    await fs.mkdir(directory, { recursive: true });
    const command = join(directory, "fixture-cli");
    await fs.writeFile(command, "fake executable fixture", { mode: 0o700 });
    f.onPath.mockImplementation((name, env) =>
      onPath(name, {
        PATH: env!
          .PATH!.split(delimiter)
          .filter((entry) => entry.startsWith(f.home + "/"))
          .join(delimiter),
      }),
    );
    expect(await f.cli.run(["status"])).toEqual({ installed: true, ok: true, output: "" });
    expect(f.execute.mock.calls[0][0]).toBe(command);
    const login = f.cli.login();
    expect(f.start.mock.calls[0][0]).toBe(command);
    const expectedPath = [...new Set([f.env.PATH, directory, ...fallbackFolders(f.home)])].join(
      delimiter,
    );
    expect(f.execute.mock.calls[0][2].env).toEqual({ PATH: expectedPath, KEEP: "kept" });
    expect(f.start.mock.calls[0][2].env).toEqual({ PATH: expectedPath, KEEP: "kept" });
    f.child.emit("close", 0);
    await login;
  },
);

it.each([0, 1, 2, 3])(
  "searches fallback folders in order starting at available folder %s",
  async (first) => {
    const f = runnerFixture();
    const folders = fallbackFolders(f.home);
    const installed = new Set(folders.slice(first));
    f.onPath.mockImplementation((name, env) => {
      const folder = env!.PATH!.split(delimiter).find((entry) => installed.has(entry));
      return folder ? join(folder, name) : undefined;
    });
    await f.cli.run(["status"]);
    expect(f.execute.mock.calls[0][0]).toBe(join(folders[first], "fixture-cli"));
    expect(f.onPath.mock.calls).toEqual([
      ["fixture-cli", f.env],
      ["fixture-cli", { ...f.env, PATH: folders.join(delimiter) }],
    ]);
  },
);

it("prefers PATH over fallback folders and keeps original child PATH entries first without duplicates", async () => {
  const f = runnerFixture();
  const folders = fallbackFolders(f.home);
  f.env.PATH = ["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter);
  await f.cli.run(["status"]);
  const login = f.cli.login();
  expect(f.onPath.mock.calls).toEqual([
    ["fixture-cli", f.env],
    ["fixture-cli", f.env],
  ]);
  expect(f.execute.mock.calls[0][0]).toBe("/fake/bin/fixture-cli");
  expect(f.start.mock.calls[0][0]).toBe("/fake/bin/fixture-cli");
  const expectedPath = [
    "/launch/bin",
    folders[2],
    folders[0],
    "/fake/bin",
    folders[1],
    folders[3],
  ].join(delimiter);
  expect(f.execute.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.start.mock.calls[0][2].env?.PATH).toBe(expectedPath);
  expect(f.env.PATH).toBe(["/launch/bin", folders[2], "/launch/bin", folders[0]].join(delimiter));
  f.child.emit("close", 0);
  await login;
});

it.each(["ENOENT", "EACCES"])("handles a synchronous status spawn failure %s", async (code) => {
  const f = runnerFixture();
  f.execute.mockImplementation(() => {
    throw Object.assign(new Error(privateOutput), { code });
  });
  expect(await f.cli.run(["status"])).toEqual({
    installed: code !== "ENOENT",
    ok: false,
    output: "",
  });
});

it.each([1, null])("rejects failed login exit %s with a safe storage error", async (code) => {
  const f = runnerFixture();
  const login = f.cli.login();
  f.child.emit("close", code);
  await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
});

it.each(["not on PATH", "throw", "error event"])(
  "handles login start failure: %s",
  async (kind) => {
    const f = runnerFixture();
    if (kind === "not on PATH") f.onPath.mockReturnValue(undefined);
    if (kind === "throw")
      f.start.mockImplementation(() => {
        throw new Error(privateOutput);
      });
    const login = f.cli.login();
    if (kind === "error event") f.child.emit("error", new Error(privateOutput));
    await expect(login).rejects.toMatchObject({ code: "storage", message: "storage" });
  },
);

it("rejects a second login until the first child closes, then allows another", async () => {
  const f = runnerFixture();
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

it.each(["timeout", "cancel"])(
  "kills a login on %s and rejects an unsuccessful attempt",
  async (reason) => {
    vi.useFakeTimers();
    const f = runnerFixture();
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
  },
);

it("accepts a successful login that closes just after cancellation", async () => {
  const f = runnerFixture();
  const login = f.cli.login();
  await f.cli.cancelLogin();
  expect(f.child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  f.child.emit("close", 0);
  await expect(login).resolves.toBeUndefined();
});

it("sanitizes cancellation failure and keeps the login locked until it closes", async () => {
  const f = runnerFixture();
  const login = f.cli.login();
  vi.mocked(f.child.kill).mockImplementationOnce(() => {
    throw new Error(privateOutput);
  });
  await expect(f.cli.cancelLogin()).rejects.toMatchObject({ code: "storage", message: "storage" });
  await expect(f.cli.login()).rejects.toMatchObject({ code: "invalid" });
  f.child.emit("close", 1);
  await expect(login).rejects.toMatchObject({ code: "storage" });
});

it("reports a missing CLI without running a child", async () => {
  const f = runnerFixture();
  f.onPath.mockReturnValue(undefined);
  expect(await f.cli.run(["status"])).toEqual({ installed: false, ok: false, output: "" });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.onPath.mock.calls).toEqual([
    ["fixture-cli", f.env],
    ["fixture-cli", { ...f.env, PATH: fallbackFolders(f.home).join(delimiter) }],
  ]);
});

it.each([0, 1, 2])(
  "searches common fallback folders without extras starting at available folder %s",
  async (first) => {
    const f = cliFixture();
    const folders = [join(f.home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
    const installed = new Set(folders.slice(first));
    f.onPath.mockImplementation((name, env) => {
      const folder = env!.PATH!.split(delimiter).find((entry) => installed.has(entry));
      return folder ? join(folder, name) : undefined;
    });
    const runner = createCliRunner({ ...f.options, command: "fixture-cli", loginArgs: ["login"] });
    await runner.run(["status"]);
    expect(f.execute.mock.calls[0][0]).toBe(join(folders[first], "fixture-cli"));
    expect(f.onPath.mock.calls).toEqual([
      ["fixture-cli", f.env],
      ["fixture-cli", { ...f.env, PATH: folders.join(delimiter) }],
    ]);
  },
);

it.each([
  { code: 1 },
  { code: 2 },
  { code: "ETIMEDOUT", signal: "SIGKILL" },
  { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
  { code: "ENOENT" },
])("reports process failure %j without copying the error", async (properties) => {
  const f = runnerFixture();
  f.execute.mockImplementation((_command, _args, _options, callback) => {
    callback(
      Object.assign(new Error("private process error"), properties) as ExecFileException,
      "stdout",
      "stderr",
    );
    return { stdin: null };
  });
  expect(await f.cli.run(["status"])).toEqual({
    installed: properties.code !== "ENOENT",
    ok: false,
    output: "stdoutstderr",
  });
});

it("bounds short commands, closes stdin and returns stdout plus stderr only to the main-process caller", async () => {
  const f = runnerFixture();
  const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
  f.execute.mockImplementation((_command, _args, _options, callback) => {
    callback(null, "stdout", "stderr");
    return { stdin: f.stdin } as unknown as ReturnType<typeof f.execute>;
  });
  expect(await f.cli.run(["status"])).toEqual({
    installed: true,
    ok: true,
    output: "stdoutstderr",
  });
  expect(f.execute).toHaveBeenCalledExactlyOnceWith(
    "/fake/bin/fixture-cli",
    ["status"],
    {
      encoding: "utf8",
      shell: false,
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024,
      env: { PATH: ["/fake/bin", ...fallbackFolders(f.home)].join(delimiter), KEEP: "kept" },
    },
    expect.any(Function),
  );
  expect(f.stdin.end).toHaveBeenCalledExactlyOnceWith();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it("sanitizes a timeout kill failure and releases the login lock", async () => {
  vi.useFakeTimers();
  const f = runnerFixture();
  vi.mocked(f.child.kill).mockImplementationOnce(() => {
    throw new Error(privateOutput);
  });
  const rejection = expect(f.cli.login()).rejects.toMatchObject({
    code: "storage",
    message: "storage",
  });
  await vi.advanceTimersByTimeAsync(300_000);
  await rejection;
  expect(vi.getTimerCount()).toBe(0);
  const next = f.cli.login();
  f.child.emit("close", 0);
  await next;
});

it("uses a valid override for commands and login, revalidates it and detects independently", async () => {
  const f = cliFixture();
  let override: string | undefined = join(f.home, "override-cli");
  await fs.writeFile(override, "fake", { mode: 0o700 });
  const cli = createCliRunner({
    ...f.options,
    command: "fixture-cli",
    loginArgs: ["login"],
    override: () => override,
  });
  expect(cli.resolve()?.command).toBe(override);
  await cli.run(["status"]);
  expect(f.execute.mock.calls[0][0]).toBe(override);
  expect(f.execute.mock.calls[0][2].env?.PATH?.split(delimiter)).toContain(f.home);
  const login = cli.login();
  expect(f.start.mock.calls[0][0]).toBe(override);
  f.child.emit("close", 0);
  await login;
  expect(f.onPath).not.toHaveBeenCalled();
  expect(cli.detected()).toBe("/fake/bin/fixture-cli");
  f.onPath.mockClear();
  f.execute.mockClear();
  f.start.mockClear();
  await fs.rm(override);
  expect(cli.resolve()).toBeUndefined();
  expect(await cli.run(["status"])).toEqual({ installed: false, ok: false, output: "" });
  await expect(cli.login()).rejects.toMatchObject({ code: "storage" });
  expect(f.onPath).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  override = undefined;
  expect(cli.resolve()?.command).toBe("/fake/bin/fixture-cli");
});
