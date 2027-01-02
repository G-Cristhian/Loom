import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { GeminiKey } from "./gemini-key.js";
import { json, TEMP_PREFIX } from "./safe-directory.js";
import type { CliResolution } from "./sessions/session-adapter.js";
import { StorageError } from "./storage-result.js";

const systemSettingsObject = {
  general: { plan: { enabled: true }, checkpointing: { enabled: false } },
  security: {
    auth: { selectedType: "gemini-api-key", enforcedType: "gemini-api-key" },
    folderTrust: { enabled: true },
  },
  admin: {
    secureModeEnabled: true,
    extensions: { enabled: false },
    mcp: { enabled: false },
    skills: { enabled: false },
  },
  tools: {
    core: ["read_file", "read_many_files", "glob", "grep_search", "list_directory"],
    exclude: [
      "run_shell_command",
      "write_file",
      "replace",
      "web_fetch",
      "google_web_search",
      "save_memory",
      "invoke_agent",
      "exit_plan_mode",
    ],
  },
  advanced: {
    excludedEnvVars: [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GOOGLE_GEMINI_BASE_URL",
      "GOOGLE_VERTEX_BASE_URL",
      "GOOGLE_GENAI_USE_VERTEXAI",
      "GOOGLE_CLOUD_PROJECT",
      "GOOGLE_CLOUD_PROJECT_ID",
      "GOOGLE_CLOUD_LOCATION",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GEMINI_CLI_TRUST_WORKSPACE",
      "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
      "GEMINI_CLI_HOME",
      "GEMINI_SYSTEM_MD",
      "DEBUG",
      "DEBUG_MODE",
    ],
  },
};
const systemSettings = json(systemSettingsObject);
const gradingExcludedTools = [
  "glob",
  "grep_search",
  "search_file_content",
  "list_directory",
  "read_file",
  "read_many_files",
  "run_shell_command",
  "write_file",
  "replace",
  "google_web_search",
  "web_fetch",
  "save_memory",
  "write_todos",
  "get_internal_docs",
  "activate_skill",
  "ask_user",
  "enter_plan_mode",
  "exit_plan_mode",
  "update_topic",
  "complete_task",
  "invoke_agent",
  "read_mcp_resource",
  "list_mcp_resources",
  "tracker_create_task",
  "tracker_update_task",
  "tracker_get_task",
  "tracker_list_tasks",
  "tracker_add_dependency",
  "tracker_visualize",
];
const gradingSettings = json({
  ...systemSettingsObject,
  tools: { core: [], exclude: gradingExcludedTools },
});

export interface GeminiCli {
  detected(): string | undefined;
  status(): Promise<{ installed: boolean; ready: boolean }>;
  resolve(noTools?: boolean): Promise<CliResolution>;
}

export function createGeminiCli(
  options: CliOptions & { key: Pick<GeminiKey, "key" | "status">; home: string },
): GeminiCli {
  const runner = createCliRunner({
    ...options,
    command: "gemini",
    loginArgs: [],
    omitEnv: [
      /^(GEMINI_|GOOGLE_)/i,
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
    ],
  });
  const settingsPath = join(options.home, "loom-system-settings.json");
  const gradingPath = join(options.home, "loom-grading-settings.json");

  async function prepareHome(noTools: boolean) {
    const temporary = join(options.home, `${TEMP_PREFIX}loom-system-settings-${randomUUID()}`);
    try {
      await fs.mkdir(options.home, { recursive: true, mode: 0o700 });
      if (!(await fs.lstat(options.home)).isDirectory()) throw new StorageError("storage");
      if (process.platform !== "win32") await fs.chmod(options.home, 0o700);
      await fs.writeFile(temporary, noTools ? gradingSettings : systemSettings, {
        flag: "wx",
        mode: 0o600,
      });
      await fs.rename(temporary, noTools ? gradingPath : settingsPath);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  return {
    detected: runner.detected,
    async status() {
      try {
        const installed = !!runner.resolve();
        const status = await options.key.status();
        return { installed, ready: status.keychainAvailable && status.connected };
      } catch {
        throw new StorageError("storage");
      }
    },
    async resolve(noTools = false) {
      try {
        const key = await options.key.key();
        if (!key) return { error: "notConnected" };
        const resolved = runner.resolve();
        if (!resolved) return undefined;
        await prepareHome(noTools);
        return {
          command: resolved.command,
          env: {
            ...resolved.env,
            GEMINI_API_KEY: key,
            GEMINI_CLI_HOME: options.home,
            GEMINI_CLI_SYSTEM_SETTINGS_PATH: noTools ? gradingPath : settingsPath,
            GEMINI_CLI_TRUST_WORKSPACE: "false",
          },
        };
      } catch {
        throw new StorageError("storage");
      }
    },
  };
}
