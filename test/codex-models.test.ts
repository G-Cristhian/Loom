import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fallbackCodexModels, parseCodexModels, queryCodexModels } from "../src/codex-models.js";

const row = (model: string, isDefault = false, hidden = false) => ({ model, displayName: model, isDefault, hidden });
it("prefers astra, then the CLI default, then the first model", () => {
  expect(parseCodexModels([row("first", true), row("gpt-6-astra")])?.defaultModel).toBe("gpt-6-astra");
  expect(parseCodexModels([row("first"), row("second", true)])?.defaultModel).toBe("second");
  expect(parseCodexModels([row("first"), row("second")])?.defaultModel).toBe("first");
});
it("rejects malformed and empty catalogs and excludes hidden models", () => {
  expect(parseCodexModels([row("hidden", true, true), row("visible")])?.models).toEqual([{ id: "visible", label: "visible" }]);
  expect(parseCodexModels([{ model: "broken" }])).toBeUndefined();
  expect(parseCodexModels([])).toBeUndefined();
});
it("provides separate curated account fallbacks", () => {
  expect(fallbackCodexModels("chatgpt").defaultModel).toBe("gpt-6-astra");
  expect(fallbackCodexModels("apiKey").defaultModel).toBe("gpt-6-astra");
  expect(fallbackCodexModels("chatgpt").models.length).toBeGreaterThan(fallbackCodexModels("apiKey").models.length);
});
it("returns without a catalog when the process cannot start or times out", async () => {
  expect(await queryCodexModels("/no/such/codex", process.env, 100)).toBeUndefined();
  const directory = await mkdtemp(join(tmpdir(), "loom-model-timeout-"));
  try {
    const executable = join(directory, "codex");
    await writeFile(executable, "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
    expect(await queryCodexModels(executable, process.env, 100)).toBeUndefined();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
