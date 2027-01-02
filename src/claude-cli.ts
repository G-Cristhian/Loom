import { join } from "node:path";
import { createCliRunner, type CliOptions } from "./cli-runner.js";
import type { Keychain } from "./keychain.js";
import { StorageError } from "./storage-result.js";
import { hasControlCharacters } from "./text-validation.js";
import type { ClaudeStatus } from "./claude-bridge.js";

const TOKEN_ACCOUNT = "claude:oauth-token";

export interface ClaudeCli {
  detected(): string | undefined;
  resolve(): Promise<{ command: string; env: NodeJS.ProcessEnv } | undefined>;
  status(): Promise<ClaudeStatus>;
  login(): Promise<void>;
  cancelLogin(): Promise<void>;
  saveToken(token: unknown): Promise<void>;
  removeToken(): Promise<void>;
  env(): Promise<{ CLAUDE_CODE_OAUTH_TOKEN?: string }>;
}

export function createClaudeCli(options: CliOptions & { keychain: Keychain }): ClaudeCli {
  const keychain = options.keychain;
  const runner = createCliRunner({
    ...options,
    command: "claude",
    loginArgs: ["auth", "login"],
    omitEnv: ["CLAUDE_CODE_OAUTH_TOKEN"],
    extraFolders: (home) => [join(home, ".claude", "local")],
  });

  async function token(): Promise<string | undefined> {
    try {
      return (await keychain.available()) ? await keychain.get(TOKEN_ACCOUNT) : undefined;
    } catch {
      return undefined;
    }
  }

  async function env() {
    const saved = await token();
    return saved ? { CLAUDE_CODE_OAUTH_TOKEN: saved } : {};
  }

  return {
    detected: runner.detected,
    async resolve() {
      const resolved = runner.resolve();
      return resolved ? { ...resolved, env: { ...resolved.env, ...(await env()) } } : undefined;
    },
    async status() {
      const [saved, status] = await Promise.all([
        token(),
        runner.run(["auth", "status", "--json"]),
      ]);
      let signedIn = false;
      if (status.ok) {
        try {
          signedIn = JSON.parse(status.output)?.loggedIn === true;
        } catch {}
      }
      return { installed: status.installed, signedIn, tokenSaved: !!saved };
    },
    login: runner.login,
    cancelLogin: runner.cancelLogin,
    async saveToken(value) {
      if (typeof value !== "string") throw new StorageError("invalid");
      const valueTrimmed = value.trim();
      if (
        !valueTrimmed.startsWith("sk-ant-") ||
        valueTrimmed.length < 20 ||
        valueTrimmed.length > 512 ||
        /\s/u.test(valueTrimmed) ||
        hasControlCharacters(valueTrimmed)
      )
        throw new StorageError("invalid");
      try {
        await keychain.set(TOKEN_ACCOUNT, valueTrimmed);
      } catch {
        throw new StorageError("storage");
      }
    },
    async removeToken() {
      try {
        await keychain.delete(TOKEN_ACCOUNT);
      } catch {
        throw new StorageError("storage");
      }
    },
    env,
  };
}
