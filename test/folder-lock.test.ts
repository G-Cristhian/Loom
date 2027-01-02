import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createFolderLock,
  fullClaude,
  wrapClaude,
  macClaudeArgs,
  FOLDER_LOCK_WARNING,
} from "../src/sessions/folder-lock.js";
import { claudeSession } from "../src/sessions/claude-session.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "folder-lock-"));
  roots.push(root);
  const cwd = join(root, "project"),
    home = join(root, "home"),
    config = join(root, "config");
  for (const path of [cwd, home, config]) mkdirSync(path);
  return { root, cwd, home, config };
}
it("binds the project, Claude state and private scratch writable before making /tmp read-only", () => {
  const { cwd, home, config } = fixture();
  const result = wrapClaude(
    "/usr/bin/true",
    ["arg"],
    cwd,
    { HOME: home, CLAUDE_CONFIG_DIR: config, PATH: "" },
    "/usr/bin/bwrap",
  );
  roots.push(result.scratchDirectory);
  expect(result.command).toBe("/usr/bin/bwrap");
  expect(result.args.slice(0, 13)).toEqual([
    "--die-with-parent",
    "--new-session",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--bind",
    cwd,
  ]);
  const binds = result.args.flatMap((v, i, a) => (v === "--bind" ? [a[i + 1]] : []));
  expect(binds).toEqual([
    cwd,
    join(home, ".claude"),
    join(home, ".claude.json"),
    config,
    result.scratchDirectory,
  ]);
  expect(dirname(result.scratchDirectory)).toBe(tmpdir());
  expect(result.scratchDirectory).toMatch(/[/\\]loom-claude-[^/\\]+$/);
  expect(statSync(result.scratchDirectory).isDirectory()).toBe(true);
  expect(statSync(result.scratchDirectory).mode & 0o777).toBe(0o700);
  expect(result.args.slice(-16, -5)).toEqual([
    "--setenv",
    "TMPDIR",
    result.scratchDirectory,
    "--setenv",
    "TMP",
    result.scratchDirectory,
    "--setenv",
    "TEMP",
    result.scratchDirectory,
    "--remount-ro",
    "/tmp",
  ]);
  const remount = result.args.indexOf("--remount-ro");
  expect(result.args.indexOf("--tmpfs")).toBeLessThan(result.args.indexOf("--bind"));
  expect(result.args.lastIndexOf("--bind")).toBeLessThan(remount);
  expect(remount).toBeLessThan(result.args.indexOf("--chdir"));
  expect(result.args.slice(-5)).toEqual(["--chdir", cwd, "--", "/usr/bin/true", "arg"]);
  expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe("");
});
it.skipIf(tmpdir() !== "/tmp")(
  "preserves a /tmp project, config, CLI and node interpreter before remounting /tmp",
  () => {
    const { root, cwd, home, config } = fixture();
    const cli = join(root, "cli"),
      command = join(root, "claude"),
      node = join(root, "node");
    writeFileSync(cli, "fake CLI", { mode: 0o755 });
    symlinkSync(cli, command);
    writeFileSync(node, "fake node", { mode: 0o755 });
    const result = wrapClaude(
      command,
      [],
      cwd,
      { HOME: home, CLAUDE_CONFIG_DIR: config, PATH: root },
      "/fake/bwrap",
    );
    roots.push(result.scratchDirectory);
    const mounts = result.args.flatMap((value, i, args) =>
      value === "--bind" || value === "--ro-bind" ? [args.slice(i, i + 3)] : [],
    );
    expect(mounts).toEqual([
      ["--ro-bind", "/", "/"],
      ["--bind", cwd, cwd],
      ["--bind", join(home, ".claude"), join(home, ".claude")],
      ["--bind", join(home, ".claude.json"), join(home, ".claude.json")],
      ["--bind", config, config],
      ["--ro-bind", command, command],
      ["--ro-bind", cli, cli],
      ["--ro-bind", node, node],
      ["--bind", result.scratchDirectory, result.scratchDirectory],
    ]);
    expect(result.args.indexOf("--tmpfs")).toBeLessThan(result.args.indexOf("--bind"));
    expect(result.args.lastIndexOf("--ro-bind")).toBeLessThan(result.args.indexOf("--remount-ro"));
    expect(result.args.lastIndexOf("--bind")).toBeLessThan(result.args.indexOf("--remount-ro"));
  },
);
it.each(["project", "config"] as const)(
  "keeps /tmp writable when the %s resolves to it",
  (location) => {
    const { root, cwd, home, config } = fixture();
    const alias = join(root, "tmp-alias");
    symlinkSync("/tmp", alias);
    const result = wrapClaude(
      "/fake/claude",
      [],
      location === "project" ? alias : cwd,
      { HOME: home, CLAUDE_CONFIG_DIR: location === "config" ? alias : config, PATH: "" },
      "/fake/bwrap",
    );
    roots.push(result.scratchDirectory);
    const binds = result.args.flatMap((value, i, args) =>
      value === "--bind" ? [args.slice(i + 1, i + 3)] : [],
    );
    expect(binds).toContainEqual(["/tmp", "/tmp"]);
    expect(result.args).not.toContain("--remount-ro");
    expect(result.args[result.args.indexOf("--chdir") + 1]).toBe(
      location === "project" ? "/tmp" : cwd,
    );
  },
);
it("selects only Claude Full turns with tools", () => {
  const full = { terminal: { permission: "full" as const, allowedCommands: "" } };
  expect(fullClaude("claude", full)).toBe(true);
  expect(fullClaude("codex", full)).toBe(false);
  expect(fullClaude("claude", { ...full, noTools: true })).toBe(false);
  expect(
    fullClaude("claude", { terminal: { permission: "allowed", allowedCommands: "git" } }),
  ).toBe(false);
  expect(fullClaude("claude", { terminal: { permission: "none", allowedCommands: "" } })).toBe(
    false,
  );
});
it("reports unlocked for a failed probe, a missing executable, and Windows", () => {
  const { root } = fixture();
  writeFileSync(join(root, "bwrap"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(createFolderLock("linux", { PATH: root })).toEqual({ locked: false, bwrap: undefined });
  expect(createFolderLock("linux", { PATH: "" }).locked).toBe(false);
  expect(createFolderLock("win32", { PATH: root }).locked).toBe(false);
  expect(FOLDER_LOCK_WARNING).toContain("not locked");
});

it("uses the Mac sandbox and merges existing settings and permission arguments", () => {
  const { cwd } = fixture();
  expect(createFolderLock("darwin", { PATH: "" }).locked).toBe(true);
  const existing = {
    permissions: { allow: ["Read"] },
    sandbox: { network: { allowedDomains: ["example.com"] } },
    model: "test",
  };
  writeFileSync(join(cwd, "settings.json"), JSON.stringify(existing));
  for (const settingsArgs of [
    ["--settings", JSON.stringify(existing)],
    ["--settings=settings.json"],
  ]) {
    const args = macClaudeArgs(["--permission-mode", "dontAsk", ...settingsArgs], cwd);
    expect(args.slice(0, 2)).toEqual(["--permission-mode", "dontAsk"]);
    expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
    expect(JSON.parse(args[args.length - 1])).toEqual({
      ...existing,
      permissions: { ...existing.permissions, blockWritesOutsideWorkingDirectories: true },
      sandbox: {
        ...existing.sandbox,
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        failIfUnavailable: true,
      },
    });
  }
  expect(JSON.parse(macClaudeArgs([], cwd)[1])).toEqual({
    permissions: { blockWritesOutsideWorkingDirectories: true },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
    },
  });
});

it("merges the args builder's guardrail hook with Mac sandbox settings once", () => {
  const { cwd } = fixture();
  const adapter = claudeSession({
    status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
    resolve: async () => undefined,
  });
  const config = { cwd, prompt: "--safe-mode", model: "fixture" };
  const base = adapter.args(config);
  expect(adapter.args({ ...config, guardrailHook: undefined })).toEqual(base);
  const guarded = adapter.args({ ...config, guardrailHook: "fixture-hook" });
  expect(guarded[guarded.indexOf("--system-prompt") + 1]).toBe("--safe-mode");
  for (const args of [guarded, macClaudeArgs(guarded, cwd)]) {
    expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
    expect(args.filter((arg) => arg === "--safe-mode")).toHaveLength(1);
    expect(args).toContain("--disable-slash-commands");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toMatchObject({
      hooks: {
        PreToolUse: [
          { matcher: "*", hooks: [{ type: "command", command: "fixture-hook", timeout: 10 }] },
        ],
      },
    });
  }
  expect(JSON.parse(macClaudeArgs(guarded, cwd).at(-1)!)).toMatchObject({
    permissions: { blockWritesOutsideWorkingDirectories: true },
    sandbox: { enabled: true, failIfUnavailable: true },
  });
});
it.skipIf(tmpdir() !== "/tmp")(
  "keeps hook runtime, modules and rules readable through the bwrap wrapper",
  () => {
    const { root, cwd, home } = fixture();
    const runtime = join(root, "runtime"),
      modules = join(root, "app"),
      guard = join(root, "loom-guard-fixture");
    for (const directory of [runtime, modules, guard]) mkdirSync(directory);
    const args = claudeSession({
      status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
      resolve: async () => undefined,
    }).args({ cwd, prompt: "fixture", model: "fixture", guardrailHook: "fixture-hook" });
    const result = wrapClaude("/fake/claude", args, cwd, { HOME: home, PATH: "" }, "/fake/bwrap", [
      runtime,
      modules,
      guard,
    ]);
    roots.push(result.scratchDirectory);
    expect(result.args.slice(result.args.indexOf("--") + 2)).toEqual(args);
    for (const directory of [runtime, modules, guard]) {
      const index = result.args.indexOf(directory);
      expect(result.args.slice(index - 1, index + 2)).toEqual(["--ro-bind", directory, directory]);
      expect(index).toBeLessThan(result.args.indexOf("--remount-ro"));
    }
  },
);
