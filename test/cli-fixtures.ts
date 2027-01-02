import { PassThrough } from "node:stream";
import { ChildProcess, type ExecFileException } from "node:child_process";
import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import type { CliOptions } from "../src/cli-runner.js";
import { createClaudeCli } from "../src/claude-cli.js";
import { createCodexCli } from "../src/codex-cli.js";
import { createGeminiCli } from "../src/gemini-cli.js";
import { createGeminiKey } from "../src/gemini-key.js";
import { fakeKeychain } from "./agent-fixtures.js";

export const fakeToken = "sk-ant-oat01-fixture-only-not-a-real-token";
export const tokenAccount = "claude:oauth-token";
export const privateOutput = "Logged in using an API key - fixture-only-masked-value";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

export function cliFixture(
  command = "fixture-cli",
  response: { stdout?: string; stderr?: string; error?: ExecFileException } = {},
) {
  const home = mkdtempSync(join(tmpdir(), "loom-cli-"));
  roots.push(home);
  const stdin = { end: vi.fn() };
  const execute = vi.fn<NonNullable<CliOptions["execFile"]>>(
    (_command, _args, _options, callback) => {
      callback(response.error ?? null, response.stdout ?? "", response.stderr ?? "");
      return { stdin } as unknown as ReturnType<NonNullable<CliOptions["execFile"]>>;
    },
  );
  const child = new ChildProcess();
  vi.spyOn(child, "kill").mockReturnValue(true);
  const start = vi.fn<NonNullable<CliOptions["spawn"]>>(() => child);
  const onPath = vi.fn<NonNullable<CliOptions["onPath"]>>(() => `/fake/bin/${command}`);
  const env: NodeJS.ProcessEnv = {
    PATH: "/fake/bin",
    KEEP: "kept",
    CLAUDE_CODE_OAUTH_TOKEN: "parent-fixture-token",
  };
  const options = { execFile: execute, spawn: start, onPath, env, homedir: home };
  return { options, execute, start, child, stdin, onPath, env, home };
}

export function claudeFixture(override?: CliOptions["override"]) {
  const f = cliFixture("claude", { stdout: '{"loggedIn":false}' });
  const keychain = fakeKeychain();
  return { ...f, keychain, cli: createClaudeCli({ ...f.options, keychain, override }) };
}

export function codexFixture(override?: CliOptions["override"]) {
  const f = cliFixture("codex", {
    error: Object.assign(new Error("Not logged in"), { code: 1 }),
    stderr: "Not logged in",
  });
  Object.assign(f.env, {
    CODEX_HOME: join(f.home, "custom-codex"),
    OPENAI_API_KEY: "fixture-openai-key",
    CODEX_API_KEY: "fixture-codex-key",
  });
  return { ...f, cli: createCodexCli({ ...f.options, override }) };
}

export function geminiFixture(override?: CliOptions["override"], keychain = fakeKeychain()) {
  const f = cliFixture("gemini");
  const key = createGeminiKey({ keychain });
  const home = join(f.home, "gemini-home");
  return {
    ...f,
    key,
    keychain,
    cliHome: home,
    cli: createGeminiCli({ ...f.options, override, key, home }),
  };
}

export function sessionSpawnFixture() {
  const children: ChildProcess[] = [];
  const start = vi.fn<import("../src/session-runner.js").SessionSpawn>(() => {
    const child = new ChildProcess();
    Object.assign(child, {
      pid: 10000 + children.length,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    vi.spyOn(child, "kill").mockReturnValue(true);
    children.push(child);
    return child;
  });
  const line = (value: unknown, index = children.length - 1) =>
    children[index].stdout!.emit("data", Buffer.from(JSON.stringify(value) + "\n"));
  return { start, children, line };
}
