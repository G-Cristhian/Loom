import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { importAgents } from "../src/agent-transfer-import.js";
import { AGENT_COVERS, coverFor } from "../src/agents/agent-covers.js";
import { AGENT_COLORS } from "../src/agents/agent-data.js";
import { recoverAgent } from "../src/agents/agent-validation.js";
import { versionChanges, versionState } from "../src/agents/agent-versions.js";
import { S } from "../src/strings.js";
import { identity, savedAgent } from "./agent-fixtures.js";
import { transferFile, transferStores } from "./agent-transfer-fixtures.js";

it("has a large and a small file for every cover, and no spare files", async () => {
  const names = AGENT_COVERS.filter(Boolean)
    .map((id) => `${id}.avif`)
    .sort();
  expect(new Set(names).size).toBe(names.length);
  for (const folder of ["ui/src/covers", "ui/src/covers/thumbs"]) {
    expect((await fs.readdir(folder)).filter((file) => file.endsWith(".avif")).sort()).toEqual(
      names,
    );
  }
});

it("follows the color until a cover is chosen", () => {
  expect(new Set(AGENT_COLORS.map((color) => coverFor({ color, cover: "" }))).size).toBe(
    AGENT_COLORS.length,
  );
  expect(coverFor({ color: "blue", cover: "tall-ship" })).toBe("tall-ship");
});

it("reads agents saved before descriptions, icons and covers existed, and replaces unknown values", () => {
  const agent = savedAgent();
  expect(
    recoverAgent({ ...agent, identity: { name: "Ada", role: "Helper", color: "violet" } })
      ?.identity,
  ).toEqual(identity({ name: "Ada", role: "Helper", color: "violet" }));
  expect(
    recoverAgent({
      ...agent,
      identity: {
        name: "Ada",
        role: "",
        color: "blue",
        description: 4,
        icon: "dragon",
        cover: "../secret",
      },
    })?.identity,
  ).toEqual(identity({ name: "Ada" }));
});

it("imports files exported before the new fields existed, and rejects invalid ones", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-identity-"));
  try {
    const stores = await transferStores(root);
    const file = JSON.parse(JSON.stringify(transferFile().file));
    for (const agent of file.agents)
      for (const key of ["description", "icon", "cover"]) delete agent.agent.identity[key];
    expect(await importAgents(JSON.stringify(file), {}, stores)).toMatchObject({
      agents: 2,
      errors: [],
    });
    expect((await stores.agents.get("grace"))?.identity).toEqual(
      identity({ name: "Grace", role: "Review", color: "green" }),
    );
    file.agents[0].agent.identity.cover = "unknown-cover";
    const rejected = await importAgents(JSON.stringify(file), {}, stores);
    expect(rejected.agents).toBe(0);
    expect(rejected.errors).not.toEqual([]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("lists description, icon and cover changes in version history", () => {
  const before = versionState(savedAgent());
  const after = versionState(
    savedAgent({
      identity: { ...before.agent.identity, description: "New", icon: "book", cover: "tall-ship" },
    }),
  );
  const { fields } = S.agents.versions;
  expect(versionChanges(before, after)).toMatchObject([
    { label: fields.description, after: "New" },
    { label: fields.icon, before: S.identity.icons.bot, after: S.identity.icons.book },
    { label: fields.cover, before: S.identity.autoCover, after: "Tall ship" },
  ]);
  const recolored = versionState(
    savedAgent({ identity: { ...before.agent.identity, color: "green" } }),
  );
  expect(versionChanges(before, recolored).map((change) => change.label)).toEqual([fields.color]);
});
