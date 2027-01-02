import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { MAX_AGENT_MEMORY } from "../src/agents/agent-memory.js";
import { agentInput, draft, fakeKeychain } from "./agent-fixtures.js";

let root: string;
let store: AgentFileStore;
const path = () => join(root, "agents", "ada", "memory.md");
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-memory-"));
  store = new AgentFileStore(root, fakeKeychain(), join(root, "home"));
  await store.initialize();
  const agent = draft();
  agent.memory.seed = "Seed\n";
  await store.save(agent);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("reads the seed without writing, creates on save, and retains an empty file on clear", async () => {
  expect(await store.readMemory("ada")).toEqual({ text: "Seed\n", overLimit: false });
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
  const text = " \nNotes\r\n  ";
  await store.saveMemory("ada", text);
  expect(await fs.readFile(path(), "utf8")).toBe(text);
  expect(await store.readMemory("ada")).toEqual({ text, overLimit: false });
  await store.saveMemory("ada", "");
  expect(await fs.readFile(path(), "utf8")).toBe("");
  expect(await new AgentFileStore(root, fakeKeychain(), root).readMemory("ada")).toEqual({
    text: "",
    overLimit: false,
  });
});

it.each([undefined, "", "Existing", "Existing\n", " \n\t"])(
  "appends to seed or saved memory with exact spacing: %j",
  async (current) => {
    if (current !== undefined) await store.saveMemory("ada", current);
    const previous = (current ?? "Seed\n").trimEnd();
    expect(await store.appendMemory("ada", "## 2026-01-02 03:04\n\n- Fact.\n")).toBe("added");
    expect(await fs.readFile(path(), "utf8")).toBe(
      previous + (previous ? "\n\n" : "") + "## 2026-01-02 03:04\n\n- Fact.\n",
    );
  },
);

it("returns full without any write when appending would exceed the cap", async () => {
  await store.saveMemory("ada", "x".repeat(MAX_AGENT_MEMORY - 2));
  const original = await fs.readFile(path(), "utf8");
  const write = vi.spyOn(fs, "writeFile");
  expect(await store.appendMemory("ada", "x")).toBe("full");
  expect(write).not.toHaveBeenCalled();
  expect(await fs.readFile(path(), "utf8")).toBe(original);
});

it("leaves memory absent if an append to the seed is full", async () => {
  expect(await store.appendMemory("ada", "x".repeat(MAX_AGENT_MEMORY))).toBe("full");
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
});

it("accepts exactly the cap using JS length and preserves the old file on invalid saves", async () => {
  const text = "😀".repeat(MAX_AGENT_MEMORY / 2);
  await store.saveMemory("ada", text);
  expect(await store.readMemory("ada")).toEqual({ text, overLimit: false });
  for (const invalid of [text + "x", undefined, null, 0, {}, []]) {
    await expect(async () => store.saveMemory("ada", invalid)).rejects.toMatchObject({
      code: "invalid",
    });
  }
  expect(await fs.readFile(path(), "utf8")).toBe(text);
});

it.each(["a", "界", "😀"])(
  "bounds externally oversized UTF-8 files (%s) and refuses to append",
  async (character) => {
    const text = character.repeat(MAX_AGENT_MEMORY + 5);
    await fs.writeFile(path(), text);
    expect(await store.readMemory("ada")).toEqual({
      text: text.slice(0, MAX_AGENT_MEMORY),
      overLimit: true,
    });
    expect(await store.appendMemory("ada", "New")).toBe("full");
    expect(await fs.readFile(path(), "utf8")).toBe(text);
    await store.saveMemory("ada", "Trimmed");
    expect(await store.readMemory("ada")).toEqual({ text: "Trimmed", overLimit: false });
  },
);

it("bounds an oversized seed without creating a file", async () => {
  const agent = (await store.get("ada"))!;
  await store.save({
    ...agentInput(agent),
    memory: { ...agent.memory, seed: "s".repeat(MAX_AGENT_MEMORY + 1) },
  });
  expect(await store.readMemory("ada")).toEqual({
    text: "s".repeat(MAX_AGENT_MEMORY),
    overLimit: true,
  });
  expect(await store.appendMemory("ada", "New")).toBe("full");
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves the memory file and its mtime through edits and disabling, then deletes it with the agent", async () => {
  await store.saveMemory("ada", "Persistent\n");
  const time = new Date("2020-01-01T00:00:00Z");
  await fs.utimes(path(), time, time);
  const agent = (await store.get("ada"))!;
  for (const enabled of [true, false]) {
    await store.save({
      ...agentInput(agent),
      identity: { ...agent.identity, name: "Renamed" },
      memory: { ...agent.memory, enabled, seed: "Changed seed" },
    });
    expect(await fs.readFile(path(), "utf8")).toBe("Persistent\n");
    expect((await fs.stat(path())).mtimeMs).toBe(time.getTime());
  }
  await store.delete("ada");
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
  expect(await store.list()).toEqual([]);
});

it("loads old saved config as disabled without rewriting it", async () => {
  const configPath = join(root, "agents", "ada", "memory", "config.json");
  const config = JSON.parse(await fs.readFile(configPath, "utf8"));
  delete config.enabled;
  const old = JSON.stringify(config);
  await fs.writeFile(configPath, old);
  expect((await store.get("ada"))?.memory.enabled).toBe(false);
  expect(await fs.readFile(configPath, "utf8")).toBe(old);
});

it.each([undefined, null, 1, "", "../ada", "Ada", "missing"])(
  "rejects invalid or missing agents on every memory operation: %#",
  async (id) => {
    for (const operation of [
      () => store.readMemory(id),
      () => store.saveMemory(id, "text"),
      () => store.appendMemory(id, "text"),
    ]) {
      await expect(async () => operation()).rejects.toMatchObject({ code: "invalid" });
    }
  },
);

it.each(["symlink", "directory"])(
  "refuses a %s in place of memory.md on reads and writes",
  async (kind) => {
    const target = join(root, "target");
    await fs.writeFile(target, "Untouched");
    if (kind === "symlink") await fs.symlink(target, path());
    else await fs.mkdir(path());
    for (const operation of [
      () => store.readMemory("ada"),
      () => store.saveMemory("ada", "text"),
      () => store.appendMemory("ada", "text"),
    ]) {
      await expect(operation()).rejects.toMatchObject({ code: "storage" });
    }
    expect(await fs.readFile(target, "utf8")).toBe("Untouched");
  },
);

it("serializes concurrent reads, appends, clears and agent edits without lost memory", async () => {
  const agent = (await store.get("ada"))!;
  const results = await Promise.all([
    store.saveMemory("ada", ""),
    store.appendMemory("ada", "One"),
    store.readMemory("ada"),
    store.save({ ...agentInput(agent), memory: { ...agent.memory, enabled: true } }),
    store.appendMemory("ada", "Two"),
  ]);
  expect(results[2]).toEqual({ text: "One", overLimit: false });
  expect(await store.readMemory("ada")).toEqual({ text: "One\n\nTwo", overLimit: false });
  expect(
    (await fs.readdir(join(root, "agents"))).filter((name) => name.startsWith(".tmp-")),
  ).toEqual([]);
});

it("retains previous memory and cleans up staging files if rename fails", async () => {
  await store.saveMemory("ada", "Original");
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Fixture write failure"));
  await expect(store.saveMemory("ada", "Replacement")).rejects.toThrow();
  expect(await store.readMemory("ada")).toEqual({ text: "Original", overLimit: false });
  expect(await fs.readdir(join(root, "agents"))).toEqual(["ada"]);
});

it("does not split a surrogate pair at the external-file read cap", async () => {
  const prefix = "x".repeat(MAX_AGENT_MEMORY - 1);
  await fs.writeFile(path(), prefix + "😀newer");
  expect(await store.readMemory("ada")).toEqual({ text: prefix, overLimit: true });
});

it("reads agent configuration only for a missing memory file and avoids it on save", async () => {
  const read = vi.spyOn(fs, "readFile");
  await store.readMemory("ada");
  expect(read).toHaveBeenCalledTimes(7);
  read.mockClear();
  await store.saveMemory("ada", "Saved");
  await store.readMemory("ada");
  await store.appendMemory("ada", "Next");
  expect(read).not.toHaveBeenCalled();
});
