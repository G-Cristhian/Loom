import { Writable } from "node:stream";
import type { ExecFileException } from "node:child_process";
import { expect, it, vi } from "vitest";
import { createSystemKeychain, KeychainError } from "../src/keychain.js";
import { deferred } from "./agent-fixtures.js";

type Spawn = NonNullable<NonNullable<Parameters<typeof createSystemKeychain>[0]>["spawn"]>;
function fixture(platform: NodeJS.Platform = "linux", installed = true) {
  const inputs: string[] = [];
  const callbacks: Parameters<Spawn>[3][] = [];
  const streams: Writable[] = [];
  const spawn = vi.fn<Spawn>((_command, _args, _options, callback) => {
    callbacks.push(callback);
    const index = inputs.length;
    inputs.push("");
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        inputs[index] += String(chunk);
        done();
      },
    });
    streams.push(stdin);
    return { stdin };
  });
  const onPath = vi.fn((command: string) => (installed ? `/tools/${command}` : undefined));
  const keychain = createSystemKeychain({ platform, spawn, onPath });
  const finish = (stdout = "", error: ExecFileException | null = null, stderr = "") =>
    callbacks.shift()!(error, stdout, stderr);
  return { spawn, onPath, keychain, inputs, streams, finish };
}

it("uses secret-tool on Linux with the service and account, sending secrets only on stdin", async () => {
  const { keychain, spawn, inputs, finish, onPath } = fixture();
  const secret = 'secret-"\\$()';
  const saving = keychain.set("ada", secret);
  expect(spawn).toHaveBeenCalledWith(
    "/tools/secret-tool",
    ["store", "--label", "Loom ada", "service", "loom-agents", "account", "ada"],
    expect.objectContaining({
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    }),
    expect.any(Function),
  );
  expect(inputs).toEqual([secret]);
  expect(JSON.stringify(spawn.mock.calls[0][1])).not.toContain(secret);
  expect(spawn.mock.calls[0][2].shell).toBeUndefined();
  finish();
  await saving;
  const getting = keychain.get("ada");
  finish(secret + "\n");
  expect(await getting).toBe(secret);
  const deleting = keychain.delete("ada");
  finish();
  await deleting;
  expect(spawn.mock.calls[1][1]).toEqual(["lookup", "service", "loom-agents", "account", "ada"]);
  expect(spawn.mock.calls[2][1]).toEqual(["clear", "service", "loom-agents", "account", "ada"]);
  expect(await keychain.available()).toBe(true);
  expect(onPath).toHaveBeenCalledExactlyOnceWith("secret-tool");
});

it("keeps the event loop responsive while a keychain command is pending", async () => {
  const { keychain, finish } = fixture();
  let settled = false;
  const saving = keychain.set("ada", "secret").then(() => {
    settled = true;
  });
  const tick = deferred();
  setTimeout(tick.resolve, 0);
  await tick.promise;
  expect(settled).toBe(false);
  finish();
  await saving;
  expect(settled).toBe(true);
});

it("uses security's quoted interactive input and reads back the macOS key before succeeding", async () => {
  const { keychain, spawn, inputs, finish } = fixture("darwin");
  const secret = 'key"\\$(test)';
  const saving = keychain.set("ada", secret);
  expect(spawn.mock.calls[0][0]).toBe("/tools/security");
  expect(spawn.mock.calls[0][1]).toEqual(["-i"]);
  expect(inputs[0]).toBe(
    'add-generic-password -U -s loom-agents -a "ada" -w "key\\"\\\\$(test)"\n',
  );
  expect(spawn.mock.calls[0][2].shell).toBeUndefined();
  finish();
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
  expect(spawn.mock.calls[1][1]).toEqual([
    "find-generic-password",
    "-s",
    "loom-agents",
    "-a",
    "ada",
    "-w",
  ]);
  finish(secret + "\n");
  await saving;
  const deleting = keychain.delete("ada");
  finish();
  await deleting;
  expect(spawn.mock.calls[2][1]).toEqual([
    "delete-generic-password",
    "-s",
    "loom-agents",
    "-a",
    "ada",
  ]);
});

it.each(["missing", "different"])(
  "rejects a successful macOS command when the read-back key is %s",
  async (kind) => {
    const { keychain, spawn, finish } = fixture("darwin");
    const saving = keychain.set("ada", "secret");
    const assertion = expect(saving).rejects.toBeInstanceOf(KeychainError);
    finish();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    finish(
      kind === "different" ? "old-secret\n" : "",
      kind === "missing" ? Object.assign(new Error("private output"), { code: 44 }) : null,
    );
    await assertion;
  },
);

it.each(["linux", "darwin"] as const)("accepts absent entries on %s", async (platform) => {
  const { keychain, finish } = fixture(platform);
  const error = Object.assign(new Error("not found"), { code: platform === "linux" ? 1 : 44 });
  const getting = keychain.get("ada");
  finish("", error);
  expect(await getting).toBeUndefined();
  const deleting = keychain.delete("ada");
  finish("", error);
  await expect(deleting).resolves.toBeUndefined();
  const saving = keychain.set("ada", "secret");
  finish("", error);
  await expect(saving).rejects.toBeInstanceOf(KeychainError);
});

it.each(["status", "error", "signal", "throw", "stdin"])(
  "discards secrets and tool output from a spawn %s",
  async (kind) => {
    const { keychain, spawn, finish, streams } = fixture();
    const sensitive = "private-secret /private/path";
    if (kind === "throw")
      spawn.mockImplementation(() => {
        throw new Error(sensitive);
      });
    const saving = keychain.set("ada", sensitive);
    if (kind === "stdin") streams[0].emit("error", new Error(sensitive));
    else if (kind !== "throw")
      finish(
        sensitive,
        Object.assign(new Error(sensitive), {
          code: kind === "status" ? 1 : "ENOENT",
          signal: kind === "signal" ? ("SIGKILL" as const) : undefined,
        }),
        sensitive,
      );
    await expect(saving).rejects.toMatchObject({ name: "KeychainError", message: "keychain" });
    await saving.catch((error) => {
      expect(String(error)).not.toContain(sensitive);
      expect(error).not.toHaveProperty("cause");
    });
  },
);

it.each(["win32", "linux", "darwin"] as const)(
  "reports missing keychain tools on %s without spawning",
  async (platform) => {
    const { keychain, spawn, onPath } = fixture(platform, false);
    expect(await keychain.available()).toBe(false);
    await expect(keychain.set("ada", "secret")).rejects.toBeInstanceOf(KeychainError);
    await expect(keychain.get("ada")).rejects.toBeInstanceOf(KeychainError);
    await expect(keychain.delete("ada")).rejects.toBeInstanceOf(KeychainError);
    expect(onPath).toHaveBeenCalledTimes(platform === "win32" ? 0 : 1);
    expect(spawn).not.toHaveBeenCalled();
  },
);

it.each(["", "secret\ncommand", "secret\0", "secret\u007f"])(
  "rejects invalid key text before spawning: %j",
  async (secret) => {
    const { keychain, spawn } = fixture("darwin");
    await expect(keychain.set("ada", secret)).rejects.toBeInstanceOf(KeychainError);
    expect(spawn).not.toHaveBeenCalled();
  },
);

it.each(["linux", "darwin"] as const)(
  "accepts the app-wide Claude token account on %s",
  async (platform) => {
    const { keychain, spawn, finish } = fixture(platform);
    const value = "sk-ant-oat01-fixture-only";
    const saving = keychain.set("claude:oauth-token", value);
    finish();
    if (platform === "darwin") {
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
      finish(value);
    }
    await expect(saving).resolves.toBeUndefined();
  },
);
