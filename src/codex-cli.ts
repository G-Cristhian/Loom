import { join } from "node:path";
import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { CodexStatus } from "./codex-bridge.js";
import { StorageError } from "./storage-result.js";

export interface CodexCli {
  status(): Promise<CodexStatus>;
  login(): Promise<void>;
  cancelLogin(): Promise<void>;
  logout(): Promise<void>;
}

export function createCodexCli(options: CliOptions = {}): CodexCli {
  const runner = createCliRunner({
    ...options, command: "codex", loginArgs: ["login"],
    fallbackFolders: (home) => [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"],
  });
  return {
    async status() {
      const result = await runner.check(["login", "status"], (stdout, stderr): Omit<CodexStatus, "installed"> => {
        const output = stdout + "\n" + stderr;
        if (output.includes("Logged in using ChatGPT")) return { signedIn: true, method: "chatgpt" };
        if (output.includes("Logged in using an API key")) return { signedIn: true, method: "apiKey" };
        return { signedIn: true };
      });
      return { installed: result.installed, ...(result.value ?? { signedIn: false }) };
    },
    login: runner.login,
    cancelLogin: runner.cancelLogin,
    async logout() {
      const result = await runner.check(["logout"], () => true);
      if (!result.value) throw new StorageError("storage");
    },
  };
}
