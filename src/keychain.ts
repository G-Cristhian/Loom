import { execFile, type ChildProcess, type ExecFileException, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import { hasControlCharacters } from "./text-validation.js";

export interface Keychain {
  available(): Promise<boolean>;
  set(account: string, secret: string): Promise<void>;
  get(account: string): Promise<string | undefined>;
  delete(account: string): Promise<void>;
}

export class KeychainError extends Error {
  constructor() {
    super("keychain");
    this.name = "KeychainError";
  }
}

const SERVICE = "loom-agents";

export function onPath(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const directory of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      const file = resolve(directory, command);
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next PATH entry. */ }
  }
}

type Spawn = (command: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void) => Pick<ChildProcess, "stdin">;

/** Injection is for command-builder tests; they never execute a system keychain tool. */
export function createSystemKeychain(options: {
  platform?: NodeJS.Platform; spawn?: Spawn; onPath?: (command: string) => string | undefined;
} = {}): Keychain {
  const platform = options.platform ?? process.platform;
  const spawn = options.spawn ?? execFile;
  const command = (platform === "linux" || platform === "darwin")
    ? (options.onPath ?? onPath)(platform === "linux" ? "secret-tool" : "security") : undefined;
  function check(value: string) {
    if (!value || hasControlCharacters(value)) throw new KeychainError();
  }
  // security's interactive command parser accepts quoted arguments. No shell is used.
  const quote = (value: string) => '"' + value.replace(/["\\]/g, "\\$&") + '"';
  async function run(account: string, operation: "set" | "get" | "delete", secret?: string): Promise<string | undefined> {
    check(account);
    if (secret !== undefined) check(secret);
    if (!command) throw new KeychainError();
    let args: string[];
    let input: string | undefined;
    if (platform === "linux") {
      const attributes = ["service", SERVICE, "account", account];
      args = operation === "set"
        ? ["store", "--label", `Loom ${account}`, ...attributes]
        : [operation === "get" ? "lookup" : "clear", ...attributes];
      if (operation === "set") input = secret;
    } else if (operation === "set") {
      args = ["-i"];
      input = `add-generic-password -U -s ${SERVICE} -a ${quote(account)} -w ${quote(secret!)}\n`;
    } else {
      args = [operation === "get" ? "find-generic-password" : "delete-generic-password", "-s", SERVICE, "-a", account];
      if (operation === "get") args.push("-w");
    }
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        const child = spawn(command, args, { encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
          if (operation !== "set" && !error?.signal && (platform === "darwin" ? error?.code === 44
            : error?.code === 1 && !stderr && !stdout)) return resolve(undefined);
          if (error) return reject(new KeychainError());
          resolve(operation === "get" ? stdout.replace(/\r?\n$/, "") : undefined);
        });
        child.stdin?.on("error", () => reject(new KeychainError()));
        child.stdin?.end(input);
      });
    } catch {
      // Child-process errors may contain args, input or tool output. Never propagate them.
      throw new KeychainError();
    }
  }
  return {
    available: async () => command !== undefined,
    set: async (account, secret) => {
      await run(account, "set", secret);
      // security -i can exit successfully even when add-generic-password failed.
      if (platform === "darwin" && await run(account, "get") !== secret) throw new KeychainError();
    },
    get: (account) => run(account, "get"),
    delete: async (account) => { await run(account, "delete"); },
  };
}
