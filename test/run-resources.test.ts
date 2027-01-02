import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkRunResources } from "../src/run-resources.js";
import type { SavedProject } from "../src/projects/project.js";
import { deferred, savedAgent } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-run-resources-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
function fixture(localPath?: string) {
  const agent = savedAgent();
  const project: SavedProject = {
    id: "app",
    name: "App",
    type: "code",
    localPath,
    createdAt: agent.createdAt,
    additionalContext: "",
    agents: [],
    contextFiles: [],
  };
  const agents = { get: vi.fn(async () => agent) };
  const projects = { get: vi.fn(async () => project) };
  return {
    projects,
    project,
    check: () => checkRunResources({ agentId: agent.id, projectId: project.id }, agents, projects),
  };
}

it.each(["directory", "empty", "unset"])("accepts a project with a %s folder", async (kind) => {
  const f = fixture(kind === "directory" ? root : kind === "empty" ? "" : undefined);
  const access = vi.spyOn(fs, "access");
  expect(await f.check()).toBeUndefined();
  if (kind === "directory")
    expect(access).toHaveBeenCalledWith(root, constants.R_OK | constants.X_OK);
  else expect(access).not.toHaveBeenCalled();
});

it.each(["missing", "file", "relative", "denied"])(
  "keeps projectUnavailable for a %s folder",
  async (kind) => {
    const path = kind === "relative" ? "relative" : join(root, kind);
    if (kind === "file") await fs.writeFile(path, "file");
    if (kind === "denied") {
      await fs.mkdir(path);
      vi.spyOn(fs, "access").mockRejectedValue(
        Object.assign(new Error("Permission denied"), { code: "EACCES" }),
      );
    }
    expect(await fixture(path).check()).toBe("projectUnavailable");
  },
);

it.each(["lookup", "stat", "access"])(
  "keeps projectUnreachable when %s times out",
  async (operation) => {
    const f = fixture(root),
      pending = deferred<never>(),
      entered = deferred<void>();
    const wait = () => {
      entered.resolve();
      return pending.promise;
    };
    if (operation === "lookup") f.projects.get.mockImplementation(wait);
    else if (operation === "stat") vi.spyOn(fs, "stat").mockImplementation(wait);
    else vi.spyOn(fs, "access").mockImplementation(wait);
    vi.useFakeTimers();
    const result = f.check();
    await entered.promise;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await result).toBe("projectUnreachable");
  },
);

it("includes project lookup in the existing timeout budget and avoids access after expiry", async () => {
  const f = fixture(root),
    lookup = deferred<SavedProject>();
  const info = await fs.stat(root),
    stat = deferred<typeof info>();
  f.projects.get.mockReturnValue(lookup.promise);
  const statCall = vi.spyOn(fs, "stat").mockReturnValue(stat.promise);
  const access = vi.spyOn(fs, "access");
  vi.useFakeTimers();
  const result = f.check();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(4_000);
  lookup.resolve(f.project);
  await vi.advanceTimersByTimeAsync(0);
  expect(statCall).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await result).toBe("projectUnreachable");
  stat.resolve(info);
  await vi.advanceTimersByTimeAsync(0);
  expect(access).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
