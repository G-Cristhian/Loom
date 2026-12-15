import { ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { createCodexCli } from "../src/codex-cli.js";

type Options = NonNullable<Parameters<typeof createCodexCli>[0]>;
export const privateOutput = "Logged in using an API key - fixture-only-masked-value";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

export function codexFixture() {
  const home = mkdtempSync(join(tmpdir(), "loom-codex-"));
  roots.push(home);
  const stdin = { end: vi.fn() };
  const execute = vi.fn<NonNullable<Options["execFile"]>>((_command, _args, _options, callback) => {
    callback(Object.assign(new Error("Not logged in"), { code: 1 }), "", "Not logged in");
    return { stdin } as unknown as ReturnType<NonNullable<Options["execFile"]>>;
  });
  const child = new ChildProcess();
  vi.spyOn(child, "kill").mockReturnValue(true);
  const start = vi.fn<NonNullable<Options["spawn"]>>(() => child);
  const onPath = vi.fn<NonNullable<Options["onPath"]>>(() => "/fake/bin/codex");
  const env = { PATH: "/fake/bin", KEEP: "kept", CODEX_HOME: join(home, "custom-codex"), OPENAI_API_KEY: "fixture-openai-key", CODEX_API_KEY: "fixture-codex-key", CLAUDE_CODE_OAUTH_TOKEN: "fixture-claude-token" };
  const cli = createCodexCli({ execFile: execute, spawn: start, onPath, env, homedir: home });
  return { cli, execute, start, child, stdin, onPath, env, home };
}
