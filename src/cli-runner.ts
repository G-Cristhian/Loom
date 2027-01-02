import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { onPath, validExecutable, type Exec } from "./command-path.js";
import { StorageError } from "./storage-result.js";

type Spawn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => Pick<ChildProcess, "once" | "kill">;
interface LoginAttempt {
  child?: ReturnType<Spawn>;
  timedOut: boolean;
}

export interface CliOptions {
  override?: () => string | undefined | null;
  execFile?: Exec;
  spawn?: Spawn;
  onPath?: typeof onPath;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

export function createCliRunner(
  options: CliOptions & {
    command: string;
    extraFolders?: (home: string) => string[];
    loginArgs: string[];
    omitEnv?: (string | RegExp)[];
  },
) {
  const execute = options.execFile ?? execFile;
  const start = options.spawn ?? spawn;
  const environment = options.env ?? process.env;
  const home = options.homedir ?? homedir();
  const folders =
    process.platform === "win32"
      ? []
      : [
          join(home, ".local", "bin"),
          ...(options.extraFolders?.(home) ?? []),
          "/opt/homebrew/bin",
          "/usr/local/bin",
        ];
  const find = options.onPath ?? onPath;
  const detected = () =>
    find(options.command, environment) ??
    (folders.length
      ? find(options.command, { ...environment, PATH: folders.join(delimiter) })
      : undefined);
  const lookup = () => {
    const override = options.override?.();
    return override === undefined
      ? detected()
      : override && validExecutable(override)
        ? override
        : undefined;
  };
  const childEnv = (command: string) => {
    const env = { ...environment };
    for (const name of Object.keys(env)) {
      if (
        options.omitEnv?.some((entry) =>
          typeof entry === "string" ? name === entry : name.search(entry) !== -1,
        )
      )
        delete env[name];
    }
    if (folders.length)
      env.PATH = [
        ...new Set([
          ...(environment.PATH ?? "").split(delimiter).filter(Boolean),
          dirname(command),
          ...folders,
        ]),
      ].join(delimiter);
    return env;
  };
  let login: LoginAttempt | undefined;

  return {
    detected,
    resolve(): { command: string; env: NodeJS.ProcessEnv } | undefined {
      const command = lookup();
      return command ? { command, env: childEnv(command) } : undefined;
    },
    async run(args: string[]): Promise<{ installed: boolean; ok: boolean; output: string }> {
      try {
        const command = lookup();
        if (!command) return { installed: false, ok: false, output: "" };
        return await new Promise<{ installed: boolean; ok: boolean; output: string }>((resolve) => {
          const child = execute(
            command,
            args,
            {
              encoding: "utf8",
              shell: false,
              timeout: 15_000,
              killSignal: "SIGKILL",
              maxBuffer: 16 * 1024,
              env: childEnv(command),
            },
            (error, stdout, stderr) => {
              resolve({ installed: error?.code !== "ENOENT", ok: !error, output: stdout + stderr });
            },
          );
          child.stdin?.end();
        });
      } catch (error) {
        return {
          installed: (error as NodeJS.ErrnoException)?.code !== "ENOENT",
          ok: false,
          output: "",
        };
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
          const child = start(command, options.loginArgs, {
            shell: false,
            stdio: "ignore",
            env: childEnv(command),
          });
          attempt.child = child;
          const timer = setTimeout(() => {
            attempt.timedOut = true;
            try {
              child.kill("SIGKILL");
            } catch {
              finish(false);
            }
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
        throw new StorageError("storage");
      } finally {
        login = undefined;
      }
    },
    async cancelLogin() {
      if (!login) return;
      try {
        login.child?.kill("SIGKILL");
      } catch {
        throw new StorageError("storage");
      }
    },
  };
}
