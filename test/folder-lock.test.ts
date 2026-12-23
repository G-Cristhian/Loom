import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createFolderLock, fullClaude, wrapClaude, FOLDER_LOCK_WARNING } from "../src/sessions/folder-lock.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "folder-lock-")); roots.push(root);
  const cwd = join(root, "project"), home = join(root, "home"), config = join(root, "config");
  for (const path of [cwd, home, config]) mkdirSync(path);
  return { root, cwd, home, config };
}
it("binds only the project and Claude state writable, with private tmp and a read-only root", () => {
  const { cwd, home, config } = fixture();
  const result = wrapClaude("/usr/bin/true", ["arg"], cwd, { HOME: home, CLAUDE_CONFIG_DIR: config, PATH: "" }, "/usr/bin/bwrap");
  expect(result.command).toBe("/usr/bin/bwrap");
  expect(result.args.slice(0, 13)).toEqual(["--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--bind", cwd]);
  const binds = result.args.flatMap((v, i, a) => v === "--bind" ? [a[i + 1]] : []);
  expect(binds).toEqual([cwd, join(home, ".claude"), join(home, ".claude.json"), config]);
  expect(result.args.slice(-5)).toEqual(["--chdir", cwd, "--", "/usr/bin/true", "arg"]);
  expect(readFileSync(join(home, ".claude.json"), "utf8")).toBe("");
});
it("selects only Claude Full turns with tools", () => {
  const full = { terminal: { permission: "full" as const, allowedCommands: "" } };
  expect(fullClaude("claude", full)).toBe(true);
  expect(fullClaude("codex", full)).toBe(false);
  expect(fullClaude("claude", { ...full, noTools: true })).toBe(false);
  expect(fullClaude("claude", { terminal: { permission: "allowed", allowedCommands: "git" } })).toBe(false);
  expect(fullClaude("claude", { terminal: { permission: "none", allowedCommands: "" } })).toBe(false);
});
it("reports unlocked for a failed probe, a missing executable, and Windows", () => {
  const { root } = fixture();
  writeFileSync(join(root, "bwrap"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(createFolderLock("linux", { PATH: root })).toEqual({ locked: false, bwrap: undefined });
  expect(createFolderLock("linux", { PATH: "" }).locked).toBe(false);
  expect(createFolderLock("win32", { PATH: root }).locked).toBe(false);
  expect(FOLDER_LOCK_WARNING).toContain("not locked");
});
