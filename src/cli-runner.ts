import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname } from "node:path";
import { onPath, type Exec } from "./command-path.js";
import { StorageError } from "./storage-result.js";

type Spawn = (command: string, args: string[], options: SpawnOptions) => Pick<ChildProcess, "once" | "kill">;
interface LoginAttempt { child?: ReturnType<Spawn>; timedOut: boolean }

export interface CliOptions {
  execFile?: Exec;
  spawn?: Spawn;
  onPath?: typeof onPath;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

export function createCliRunner(options: CliOptions & {
  command: string;
  fallbackFolders: (home: string) => string[];
  loginArgs: string[];
  omitEnv?: string[];
}) {
  const execute = options.execFile ?? execFile;
  const start = options.spawn ?? spawn;
  const environment = options.env ?? process.env;
  const folders = process.platform === "win32" ? [] : options.fallbackFolders(options.homedir ?? homedir());
  const find = options.onPath ?? onPath;
  const lookup = () => find(options.command, environment)
    ?? (folders.length ? find(options.command, { ...environment, PATH: folders.join(delimiter) }) : undefined);
  const childEnv = (command: string) => {
    const env = { ...environment };
    for (const name of options.omitEnv ?? []) delete env[name];
    if (folders.length) env.PATH = [...new Set([
      ...(environment.PATH ?? "").split(delimiter).filter(Boolean), dirname(command), ...folders,
    ])].join(delimiter);
    return env;
  };
  let login: LoginAttempt | undefined;

  return {
    // Parse bounded output here so callers receive only the result they need.
    async check<T>(args: string[], parse: (stdout: string, stderr: string) => T): Promise<{ installed: boolean; value?: T }> {
      try {
        const command = lookup();
        if (!command) return { installed: false };
        return await new Promise<{ installed: boolean; value?: T }>((resolve) => {
          const child = execute(command, args, {
            encoding: "utf8", shell: false, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024, env: childEnv(command),
          }, (error, stdout, stderr) => {
            if (!error) {
              try { resolve({ installed: true, value: parse(stdout, stderr) }); return; }
              catch { /* Unusable output means the check failed. */ }
            }
            resolve({ installed: error?.code !== "ENOENT" });
          });
          child.stdin?.end();
        });
      } catch (error) {
        return { installed: (error as NodeJS.ErrnoException)?.code !== "ENOENT" };
      }
    },
    async login() {
      if (login) throw new StorageError("invalid");
      const attempt: LoginAttempt = { timedOut: false };
      login = attempt;
      try {
        const command = lookup();
        if (!command) throw new StorageError("storage");
        await new Promise<void>((resolve, reject) => {
          const child = start(command, options.loginArgs, { shell: false, stdio: "ignore", env: childEnv(command) });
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
  };
}
