import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { CodexStatus } from "./codex-bridge.js";
import { StorageError } from "./storage-result.js";

export interface CodexCli {
  detected(): string | undefined;
  resolve(): Promise<{ command: string; env: NodeJS.ProcessEnv } | undefined>;
  status(): Promise<CodexStatus>;
  login(): Promise<void>;
  cancelLogin(): Promise<void>;
  logout(): Promise<void>;
}

export function createCodexCli(options: CliOptions = {}): CodexCli {
  const runner = createCliRunner({
    ...options, command: "codex", loginArgs: ["login"], omitEnv: ["CLAUDE_CODE_OAUTH_TOKEN"],
  });
  return {
    detected: runner.detected,
    async resolve() { return runner.resolve(); },
    async status() {
      const { installed, ok, output } = await runner.run(["login", "status"]);
      if (ok && !output.includes("Not logged in")) {
        if (output.includes("Logged in using ChatGPT")) return { installed, signedIn: true, method: "chatgpt" };
        if (output.includes("Logged in using an API key")) return { installed, signedIn: true, method: "apiKey" };
      }
      return { installed, signedIn: false };
    },
    login: runner.login,
    cancelLogin: runner.cancelLogin,
    async logout() {
      const result = await runner.run(["logout"]);
      if (!result.ok) throw new StorageError("storage");
    },
  };
}
