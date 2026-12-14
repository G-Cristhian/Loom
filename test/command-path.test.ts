import fs from "node:fs/promises";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { onPath } from "../src/command-path.js";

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
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
