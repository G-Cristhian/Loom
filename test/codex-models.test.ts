import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createCodexCli } from "../src/codex-cli.js";
import {
  effectiveCodexModel,
  fallbackCodexModels,
  parseCodexModels,
  queryCodexModels,
} from "../src/codex-models.js";

const row = (model: string, isDefault = false, hidden = false) => ({
  model,
  displayName: model,
  isDefault,
  hidden,
});
it("prefers astra, then the CLI default, then the first model", () => {
  expect(parseCodexModels([row("first", true), row("gpt-6-astra")])?.defaultModel).toBe(
    "gpt-6-astra",
  );
  expect(parseCodexModels([row("first"), row("second", true)])?.defaultModel).toBe("second");
  expect(parseCodexModels([row("first"), row("second")])?.defaultModel).toBe("first");
});
it("rejects malformed and empty catalogs and excludes hidden models", () => {
  expect(parseCodexModels([row("hidden", true, true), row("visible")])?.models).toEqual([
    { id: "visible", label: "visible" },
  ]);
  expect(parseCodexModels([{ model: "broken" }])).toBeUndefined();
  expect(parseCodexModels([])).toBeUndefined();
});
it("provides separate curated account fallbacks", () => {
  expect(fallbackCodexModels("chatgpt").defaultModel).toBe("gpt-6-astra");
  expect(fallbackCodexModels("apiKey").defaultModel).toBe("gpt-6-astra");
  expect(fallbackCodexModels("chatgpt").models.length).toBeGreaterThan(
    fallbackCodexModels("apiKey").models.length,
  );
});
it("returns without a catalog when the process cannot start or times out", async () => {
  expect(await queryCodexModels("/no/such/codex", process.env, 100)).toBeUndefined();
  const directory = await mkdtemp(join(tmpdir(), "loom-model-timeout-"));
  try {
    const executable = join(directory, "codex");
    await writeFile(executable, "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
    expect(await queryCodexModels(executable, process.env, 100)).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("uses the live catalog when the CLI answers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loom-model-live-"));
  try {
    const executable = join(directory, "codex");
    await writeFile(
      executable,
      `#!/usr/bin/env node
if (process.argv[2] === "login") { console.log("Logged in using ChatGPT"); }
else {
  const readline = require("node:readline");
  readline.createInterface({ input: process.stdin }).on("line", line => {
    const msg = JSON.parse(line);
    if (msg.id === 1) console.log(JSON.stringify({ id: 1, result: {} }));
    if (msg.id === 2) console.log(JSON.stringify({ id: 2, result: { data: [{ model: "live-model", displayName: "Live model", isDefault: true, hidden: false }], nextCursor: null } }));
  });
}
`,
      { mode: 0o755 },
    );
    const cli = createCodexCli({ onPath: () => executable });
    expect(await cli.models()).toEqual({
      models: [{ id: "live-model", label: "Live model" }],
      defaultModel: "live-model",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("resolves automatic, accepted and rejected models against the same catalog", () => {
  const list = {
    models: [
      { id: "first", label: "First" },
      { id: "default", label: "Default" },
    ],
    defaultModel: "default",
  };
  expect(effectiveCodexModel("auto", list)).toBe("default");
  expect(effectiveCodexModel("first", list)).toBe("first");
  expect(effectiveCodexModel("missing", list)).toBe("default");
});

it("uses the account fallback if live discovery fails or times out", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loom-model-fallback-"));
  try {
    const executable = join(directory, "codex");
    const script = (body: string) =>
      `#!/bin/sh\nif [ "$1" = login ]; then echo 'Logged in using ChatGPT'; else ${body}; fi\n`;
    await writeFile(executable, script("exit 1"), { mode: 0o755 });
    expect(await createCodexCli({ onPath: () => executable }).models()).toEqual(
      fallbackCodexModels("chatgpt"),
    );
    await writeFile(executable, script("sleep 5"), { mode: 0o755 });
    expect(await createCodexCli({ onPath: () => executable }).models()).toEqual(
      fallbackCodexModels("chatgpt"),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 10000);
