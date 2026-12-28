import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, closeSync, realpathSync, statSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { onPath } from "../command-path.js";
import type { TurnConfig } from "./session-adapter.js";

export const FOLDER_LOCK_WARNING = "Full is not locked to the project folder on this computer: commands can change files anywhere you can.";

// The result and executable are fixed for the lifetime of this app process.
export function createFolderLock(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  let bwrap: string | undefined;
  if (platform === "linux") {
    const candidate = onPath("bwrap", env);
    if (candidate) try {
      execFileSync(candidate, ["--ro-bind", "/", "/", "--unshare-user", "true"], { env, stdio: "ignore", timeout: 5000 });
      bwrap = candidate;
    } catch { /* The kernel may reject user namespaces even when bwrap exists. */ }
  }
  return { locked: platform === "darwin" || !!bwrap, bwrap };
}
export const folderLock = createFolderLock();

export function fullClaude(backend: string, config: Pick<TurnConfig, "terminal" | "noTools">) {
  return backend === "claude" && !config.noTools && config.terminal?.permission === "full";
}

export function mergeClaudeSettings(args: string[], cwd: string, update: (settings: Record<string, unknown>) => Record<string, unknown>): string[] {
  const result = [...args];
  let settings: Record<string, unknown> = {};
  const index = result.findIndex((arg) => arg === "--settings" || arg.startsWith("--settings="));
  if (index !== -1) {
    const inline = result[index].startsWith("--settings=");
    const value = inline ? result[index].slice("--settings=".length) : result[index + 1];
    if (!value) throw new Error("Missing Claude settings value");
    const parsed: unknown = JSON.parse(value.trimStart().startsWith("{") ? value : readFileSync(resolve(cwd, value), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Claude settings");
    settings = parsed as Record<string, unknown>;
    result.splice(index, inline ? 1 : 2);
  }
  return [...result, "--settings", JSON.stringify(update(settings))];
}

// This Mac path is NOT tested; the owner must check it on his Mac.
// Claude also allows writes to the per-user temp directory ($TMPDIR on Mac),
// /tmp/claude, ~/.npm/_logs, and any directories added as working directories.
export function macClaudeArgs(args: string[], cwd: string): string[] {
  const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return mergeClaudeSettings(args, cwd, (settings) => ({ ...settings,
    permissions: { ...object(settings.permissions), blockWritesOutsideWorkingDirectories: true },
    sandbox: { ...object(settings.sandbox), enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, failIfUnavailable: true },
  }));
}

export function wrapClaude(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, bwrap: string, readable: string[] = []) {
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
  // Hook code, its runtime and private rules must survive the hidden host /tmp.
  // Bind these read-only even when a wider project mount is writable.
  for (const source of new Set(readable)) {
    const target = realpathSync(source);
    for (const path of new Set([source, target])) if (path.startsWith("/tmp/")) mountArgs.push("--ro-bind", path, path);
  }
  const directory = writable[0];
  // Allocate last so a failed mount setup cannot leave scratch behind. The runner
  // owns its lifetime once returned, including when spawning fails.
  const scratchDirectory = mkdtempSync(join(tmpdir(), "loom-claude-"));
  mountArgs.push("--bind", scratchDirectory, scratchDirectory);
  for (const name of ["TMPDIR", "TMP", "TEMP"]) mountArgs.push("--setenv", name, scratchDirectory);
  // All mount points under /tmp must exist before making its root read-only.
  // A writable bind of /tmp itself must keep the host directory writable.
  if (!writable.includes("/tmp")) mountArgs.push("--remount-ro", "/tmp");
  return { command: bwrap, args: [...mountArgs, "--chdir", directory, "--", command, ...args], scratchDirectory };
}
