import { execFile, spawn, type ChildProcess, type ExecFileOptionsWithStringEncoding, type ExecFileException, type SpawnOptions } from "node:child_process";
import { onPath, type Keychain } from "./keychain.js";
import { StorageError } from "./storage-result.js";
import { hasControlCharacters } from "./text-validation.js";
import type { ClaudeStatus } from "./claude-bridge.js";

const TOKEN_ACCOUNT = "claude-oauth-token";
type Exec = (command: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void) => Pick<ChildProcess, "stdin">;
type Spawn = (command: string, args: string[], options: SpawnOptions) => Pick<ChildProcess, "once" | "kill">;
interface LoginAttempt { child?: ReturnType<Spawn>; stopped: boolean }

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
}): ClaudeCli {
  const keychain = options.keychain;
  const execute = options.execFile ?? execFile;
  const start = options.spawn ?? spawn;
  const environment = options.env ?? process.env;
  const lookup = () => (options.onPath ?? onPath)("claude", environment);
  const childEnv = () => {
    const env = { ...environment };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    return env;
  };
  let login: LoginAttempt | undefined;

  async function token(): Promise<string | undefined> {
    try {
      return await keychain.available() ? await keychain.get(TOKEN_ACCOUNT) : undefined;
    } catch { return undefined; }
  }

  return {
    async status() {
      const tokenSaved = !!(await token());
      try {
        const command = lookup();
        if (!command) return { installed: false, signedIn: false, tokenSaved };
        return await new Promise<ClaudeStatus>((resolve) => {
          const child = execute(command, ["auth", "status", "--json"], {
            encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024, env: childEnv(),
          }, (error, stdout) => {
            let signedIn = false;
            if (!error) {
              try { signedIn = JSON.parse(stdout)?.loggedIn === true; } catch { /* Unusable output means disconnected. */ }
            }
            resolve({ installed: error?.code !== "ENOENT", signedIn, tokenSaved });
          });
          child.stdin?.end();
        });
      } catch (error) {
        return { installed: (error as NodeJS.ErrnoException)?.code !== "ENOENT", signedIn: false, tokenSaved };
      }
    },
    async login() {
      if (login) throw new StorageError("invalid");
      const attempt: LoginAttempt = { stopped: false };
      login = attempt;
      try {
        const command = lookup();
        if (!command) throw new StorageError("storage");
        await new Promise<void>((resolve, reject) => {
          const child = start(command, ["auth", "login"], { shell: false, stdio: "ignore", env: childEnv() });
          attempt.child = child;
          const timer = setTimeout(() => {
            attempt.stopped = true;
            try { child.kill("SIGKILL"); }
            catch { finish(false); }
          }, 5 * 60_000);
          const finish = (success: boolean) => {
            clearTimeout(timer);
            if (success && !attempt.stopped) resolve();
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
      login.stopped = true;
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
