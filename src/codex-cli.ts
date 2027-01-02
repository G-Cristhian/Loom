import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { CodexStatus } from "./codex-bridge.js";
import { fallbackCodexModels, queryCodexModels, type CodexModels } from "./codex-models.js";
import { StorageError } from "./storage-result.js";

export interface CodexCli {
  detected(): string | undefined;
  resolve(): Promise<{ command: string; env: NodeJS.ProcessEnv } | undefined>;
  status(): Promise<CodexStatus>;
  models(): Promise<CodexModels>;
  login(): Promise<void>;
  cancelLogin(): Promise<void>;
  logout(): Promise<void>;
}

export function createCodexCli(options: CliOptions = {}): CodexCli {
  const runner = createCliRunner({
    ...options,
    command: "codex",
    loginArgs: ["login"],
    omitEnv: ["CLAUDE_CODE_OAUTH_TOKEN"],
  });
  let cached: Promise<CodexModels> | undefined;
  const status = async (): Promise<CodexStatus> => {
    const { installed, ok, output } = await runner.run(["login", "status"]);
    if (ok && !output.includes("Not logged in")) {
      if (output.includes("Logged in using ChatGPT"))
        return { installed, signedIn: true, method: "chatgpt" };
      if (output.includes("Logged in using an API key"))
        return { installed, signedIn: true, method: "apiKey" };
    }
    return { installed, signedIn: false };
  };
  return {
    detected: runner.detected,
    async resolve() {
      return runner.resolve();
    },
    status,
    models() {
      return (cached ??= (async () => {
        const auth = await Promise.race([
          status(),
          new Promise<CodexStatus>((resolve) =>
            setTimeout(() => resolve({ installed: false, signedIn: false }), 3000),
          ),
        ]);
        const fallback = fallbackCodexModels(auth.method);
        const resolved = await runner.resolve();
        return auth.signedIn && resolved
          ? ((await queryCodexModels(resolved.command, resolved.env)) ?? fallback)
          : fallback;
      })());
    },
    async login() {
      await runner.login();
      cached = undefined;
    },
    cancelLogin: runner.cancelLogin,
    async logout() {
      const result = await runner.run(["logout"]);
      cached = undefined;
      if (!result.ok) throw new StorageError("storage");
    },
  };
}
