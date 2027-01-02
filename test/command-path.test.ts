import fs from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { onPath, validExecutable } from "../src/command-path.js";

it("finds an executable through the supplied GUI environment PATH without executing it", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-path-"));
  try {
    const first = join(root, "first");
    const second = join(root, "second");
    await fs.mkdir(first);
    await fs.mkdir(second);
    const command = join(second, "claude");
    await fs.writeFile(join(first, "claude"), "not executable", { mode: 0o600 });
    await fs.writeFile(command, "fake executable fixture", { mode: 0o700 });
    const env = { PATH: [join(root, "missing"), first, second].join(delimiter) };
    expect(onPath("claude", env)).toBe(command);
    expect(onPath("absent-command", env)).toBeUndefined();
    expect(onPath("claude", {})).toBeUndefined();
    await fs.rm(command);
    await fs.mkdir(command);
    expect(onPath("claude", env)).toBeUndefined();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("accepts only absolute executable regular files, including the Windows existence rule", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-executable-"));
  try {
    const file = join(root, "fixture-cli");
    expect(validExecutable("relative")).toBe(false);
    expect(validExecutable(file)).toBe(false);
    expect(validExecutable(root)).toBe(false);
    await fs.writeFile(file, "fake", { mode: 0o600 });
    expect(validExecutable(file)).toBe(process.platform === "win32");
    await fs.chmod(file, 0o700);
    expect(validExecutable(file)).toBe(true);
    await fs.chmod(file, 0o600);
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    expect(validExecutable(file)).toBe(false);
    for (const extension of ["exe", "EXE", "cmd", "bat", "txt"]) {
      const candidate = `${file}.${extension}`;
      await fs.writeFile(candidate, "fake", { mode: 0o600 });
      expect(validExecutable(candidate)).toBe(extension.toLowerCase() === "exe");
    }
    await fs.mkdir(`${file}-directory.exe`);
    expect(validExecutable(`${file}-directory.exe`)).toBe(false);
  } finally {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["win32", "claude.exe"],
  ["linux", "claude"],
] as const)("on %s finds %s by the plain command name", async (platform, name) => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-path-name-"));
  try {
    const empty = join(root, "empty");
    const bin = join(root, "bin");
    await fs.mkdir(empty);
    await fs.mkdir(bin);
    await fs.writeFile(join(empty, "claude.cmd"), "batch files are skipped", { mode: 0o700 });
    await fs.writeFile(join(bin, name), "fake", { mode: 0o700 });
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
    const env = { PATH: [empty, bin].join(delimiter) };
    expect(onPath("claude", env)).toBe(join(bin, name));
    expect(onPath("codex", env)).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  }
});
