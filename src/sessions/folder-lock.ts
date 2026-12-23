import { execFileSync } from "node:child_process";
import { mkdirSync, openSync, closeSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { onPath } from "../command-path.js";
import type { TurnConfig } from "./session-adapter.js";

export const FOLDER_LOCK_WARNING = "Full is not locked to the project folder on this computer: commands can change files anywhere you can.";

// The result and executable are fixed for the lifetime of this app process.
export function createFolderLock(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  // macOS folder locking is not implemented or verified here; report it unlocked
  // until the built-in sandbox and file-tool deny rules can be validated on a Mac.
  let bwrap: string | undefined;
  if (platform === "linux") {
    const candidate = onPath("bwrap", env);
    if (candidate) try {
      execFileSync(candidate, ["--ro-bind", "/", "/", "--unshare-user", "true"], { env, stdio: "ignore", timeout: 5000 });
      bwrap = candidate;
    } catch { /* The kernel may reject user namespaces even when bwrap exists. */ }
  }
  return { locked: !!bwrap, bwrap };
}
export const folderLock = createFolderLock();

export function fullClaude(backend: string, config: Pick<TurnConfig, "terminal" | "noTools">) {
  return backend === "claude" && !config.noTools && config.terminal?.permission === "full";
}

export function wrapClaude(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, bwrap: string) {
  const home = env.HOME || homedir();
  const config = resolve(cwd, env.CLAUDE_CONFIG_DIR || join(home, ".claude"));
  const state = join(home, ".claude");
  const stateFile = join(home, ".claude.json");
  mkdirSync(state, { recursive: true });
  mkdirSync(config, { recursive: true });
  closeSync(openSync(stateFile, "a"));
  const writable = [...new Set([cwd, state, stateFile, config].map((path) => realpathSync(path)))];
  const mountArgs = ["--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
  for (const path of writable) mountArgs.push("--bind", path, path);
  // /tmp is hidden by tmpfs; preserve a CLI or node interpreter installed there read-only.
  for (const executable of [command, onPath("node", env)].filter((path): path is string => !!path)) {
    let target = executable;
    try { target = realpathSync(executable); } catch { /* The spawn will report a missing CLI. */ }
    for (const path of new Set([executable, target])) {
      if (isAbsolute(path) && path.startsWith("/tmp/") && !writable.some((dir) => path === dir || (statSync(dir).isDirectory() && path.startsWith(dir + "/")))) {
        mountArgs.push("--ro-bind", path, path);
      }
    }
  }
  return { command: bwrap, args: [...mountArgs, "--chdir", realpathSync(cwd), "--", command, ...args] };
}
