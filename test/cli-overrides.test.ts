import fs from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { claudeFixture, codexFixture } from "./cli-fixtures.js";

it.each(["claude", "codex"] as const)("routes %s status and login through the override, with no fallback after removal", async (backend) => {
  let path: string | undefined;
  const f = backend === "claude" ? claudeFixture(() => path) : codexFixture(() => path);
  path = join(f.home, "override-cli");
  await fs.writeFile(path, "fake", { mode: 0o700 });
  await f.cli.status();
  expect(f.execute.mock.calls[0][0]).toBe(path);
  const login = f.cli.login();
  expect(f.start.mock.calls[0][0]).toBe(path);
  f.child.emit("close", 0); await login;
  if ("logout" in f.cli) {
    f.execute.mockImplementation((_command, _args, _options, callback) => { callback(null, "", ""); return { stdin: null }; });
    await f.cli.logout();
    expect(f.execute.mock.calls.at(-1)?.slice(0, 2)).toEqual([path, ["logout"]]);
  }
  expect(f.onPath).not.toHaveBeenCalled();
  expect(f.cli.detected()).toBe(`/fake/bin/${backend}`);
  f.onPath.mockClear(); f.execute.mockClear();
  await fs.rm(path);
  expect(await f.cli.status()).toMatchObject({ installed: false, signedIn: false });
  expect(await f.cli.resolve()).toBeUndefined();
  expect(f.execute).not.toHaveBeenCalled(); expect(f.onPath).not.toHaveBeenCalled();
});
