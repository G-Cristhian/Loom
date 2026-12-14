import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { onPath, type Exec } from "./command-path.js";
import type { Keychain } from "./keychain.js";
import { StorageError } from "./storage-result.js";
import { hasControlCharacters } from "./text-validation.js";
import type { ClaudeStatus } from "./claude-bridge.js";

const TOKEN_ACCOUNT = "claude:oauth-token";
type Spawn = (command: string, args: string[], options: SpawnOptions) => Pick<ChildProcess, "once" | "kill">;
interface LoginAttempt { child?: ReturnType<Spawn>; timedOut: boolean }

export interface ClaudeCli {
  status(): Promise<ClaudeStatus>;
  login(): Promise<void>;
  cancelLogin(): Promise<void>;
  saveToken(token: unknown): Promise<void>;
  removeToken(): Promise<void>;
  env(): Promise<{ CLAUDE_CODE_OAUTH_TOKEN?: string }>;
}

export function createClaudeCli(options: {
  keychain: Keychain;
  execFile?: Exec;
  spawn?: Spawn;
  onPath?: typeof onPath;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}): ClaudeCli {
  const keychain = options.keychain;
  const execute = options.execFile ?? execFile;
  const start = options.spawn ?? spawn;
  const environment = options.env ?? process.env;
  const home = options.homedir ?? homedir();
  const folders = process.platform === "win32" ? []
    : [join(home, ".local", "bin"), join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin"];
  const find = options.onPath ?? onPath;
  const lookup = () => find("claude", environment)
    ?? (folders.length ? find("claude", { ...environment, PATH: folders.join(delimiter) }) : undefined);
  const childEnv = (command: string) => {
    const env = { ...environment };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    if (folders.length) env.PATH = [...new Set([
      ...(environment.PATH ?? "").split(delimiter).filter(Boolean), dirname(command), ...folders,
    ])].join(delimiter);
    return env;
  };
  let login: LoginAttempt | undefined;

  async function token(): Promise<string | undefined> {
    try {
      return await keychain.available() ? await keychain.get(TOKEN_ACCOUNT) : undefined;
    } catch { return undefined; }
  }

  async function checkCli(): Promise<Omit<ClaudeStatus, "tokenSaved">> {
    try {
      const command = lookup();
      if (!command) return { installed: false, signedIn: false };
      return await new Promise<Omit<ClaudeStatus, "tokenSaved">>((resolve) => {
        const child = execute(command, ["auth", "status", "--json"], {
          encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024, env: childEnv(command),
        }, (error, stdout) => {
          let signedIn = false;
          if (!error) {
            try { signedIn = JSON.parse(stdout)?.loggedIn === true; } catch { /* Unusable output means disconnected. */ }
          }
          resolve({ installed: error?.code !== "ENOENT", signedIn });
        });
        child.stdin?.end();
      });
    } catch (error) {
      return { installed: (error as NodeJS.ErrnoException)?.code !== "ENOENT", signedIn: false };
    }
  }

  return {
    async status() {
      const [saved, status] = await Promise.all([token(), checkCli()]);
      return { ...status, tokenSaved: !!saved };
    },
    async login() {
      if (login) throw new StorageError("invalid");
      const attempt: LoginAttempt = { timedOut: false };
      login = attempt;
      try {
        const command = lookup();
        if (!command) throw new StorageError("storage");
        await new Promise<void>((resolve, reject) => {
          const child = start(command, ["auth", "login"], { shell: false, stdio: "ignore", env: childEnv(command) });
          attempt.child = child;
          const timer = setTimeout(() => {
            attempt.timedOut = true;
            try { child.kill("SIGKILL"); }
            catch { finish(false); }
          }, 5 * 60_000);
          const finish = (success: boolean) => {
            clearTimeout(timer);
            if (success && !attempt.timedOut) resolve();
            else reject(new StorageError("storage"));
          };
          child.once("error", () => finish(false));
          child.once("close", (code) => finish(code === 0));
        });
      } catch {
        // Process errors and output must never reach the renderer or logs.
        throw new StorageError("storage");
      } finally { login = undefined; }
    },
    async cancelLogin() {
      if (!login) return;
      try { login.child?.kill("SIGKILL"); }
      catch { throw new StorageError("storage"); }
    },
    async saveToken(value) {
      if (typeof value !== "string") throw new StorageError("invalid");
      const valueTrimmed = value.trim();
      if (!valueTrimmed.startsWith("sk-ant-") || valueTrimmed.length < 20 || valueTrimmed.length > 512
        || /\s/u.test(valueTrimmed) || hasControlCharacters(valueTrimmed)) throw new StorageError("invalid");
      try { await keychain.set(TOKEN_ACCOUNT, valueTrimmed); }
      catch { throw new StorageError("storage"); }
    },
    async removeToken() {
      try { await keychain.delete(TOKEN_ACCOUNT); }
      catch { throw new StorageError("storage"); }
    },
    async env() {
      const saved = await token();
      return saved ? { CLAUDE_CODE_OAUTH_TOKEN: saved } : {};
    },
  };
}
