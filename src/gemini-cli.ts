import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { GeminiKey } from "./gemini-key.js";
import { StorageError } from "./storage-result.js";

const systemSettings = {
  general: { plan: { enabled: true }, checkpointing: { enabled: false } },
  security: { auth: { selectedType: "gemini-api-key", enforcedType: "gemini-api-key" }, folderTrust: { enabled: false } },
  admin: { secureModeEnabled: true, extensions: { enabled: false }, mcp: { enabled: false }, skills: { enabled: false } },
  tools: { exclude: ["run_shell_command", "write_file", "replace"] },
};

export type GeminiCli = ReturnType<typeof createGeminiCli>;

export function createGeminiCli(options: CliOptions & { key: Pick<GeminiKey, "key" | "status">; home: string }) {
  const runner = createCliRunner({
    ...options, command: "gemini", loginArgs: [],
    omitEnv: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"],
  });
  const settingsPath = join(options.home, "loom-system-settings.json");

  async function prepareHome() {
    const temporary = join(options.home, `.tmp-loom-system-settings-${randomUUID()}`);
    try {
      await fs.mkdir(options.home, { recursive: true, mode: 0o700 });
      if (!(await fs.lstat(options.home)).isDirectory()) throw new StorageError("storage");
      if (process.platform !== "win32") await fs.chmod(options.home, 0o700);
      await fs.writeFile(temporary, JSON.stringify(systemSettings, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, settingsPath);
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  }

  return {
    detected: runner.detected,
    async status(): Promise<{ installed: boolean; ready: boolean }> {
      try {
        const installed = !!runner.resolve();
        const status = await options.key.status();
        return { installed, ready: status.keychainAvailable && status.connected };
      } catch { throw new StorageError("storage"); }
    },
    async resolve(): Promise<{ command: string; env: NodeJS.ProcessEnv } | { error: "notConnected" } | undefined> {
      try {
        const key = await options.key.key();
        if (!key) return { error: "notConnected" };
        const resolved = runner.resolve();
        if (!resolved) return undefined;
        const env = resolved.env;
        for (const name of Object.keys(env)) {
          if (/^(GEMINI_|GOOGLE_)/i.test(name)) delete env[name];
        }
        await prepareHome();
        return { command: resolved.command, env: { ...env, GEMINI_API_KEY: key, GEMINI_CLI_HOME: options.home,
          GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsPath } };
      } catch { throw new StorageError("storage"); }
    },
  };
}
