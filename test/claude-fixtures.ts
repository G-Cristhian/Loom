import { ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { createClaudeCli } from "../src/claude-cli.js";
import { fakeKeychain } from "./agent-fixtures.js";

type Options = Parameters<typeof createClaudeCli>[0];
export const fakeToken = "sk-ant-oat01-fixture-only-not-a-real-token";
export const tokenAccount = "claude:oauth-token";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

export function claudeFixture() {
  const home = mkdtempSync(join(tmpdir(), "loom-claude-"));
  roots.push(home);
  const keychain = fakeKeychain();
  const stdin = { end: vi.fn() };
  const execute = vi.fn<NonNullable<Options["execFile"]>>((_command, _args, _options, callback) => {
    callback(null, '{"loggedIn":false}', "");
    return { stdin } as unknown as ReturnType<NonNullable<Options["execFile"]>>;
  });
  const child = new ChildProcess();
  vi.spyOn(child, "kill").mockReturnValue(true);
  const start = vi.fn<NonNullable<Options["spawn"]>>(() => child);
  const onPath = vi.fn<NonNullable<Options["onPath"]>>(() => "/fake/bin/claude");
  const env = { PATH: "/fake/bin", KEEP: "kept", CLAUDE_CODE_OAUTH_TOKEN: "parent-fixture-token" };
  const cli = createClaudeCli({ keychain, execFile: execute, spawn: start, onPath, env, homedir: home });
  return { cli, keychain, execute, start, child, stdin, onPath, env, home };
}
