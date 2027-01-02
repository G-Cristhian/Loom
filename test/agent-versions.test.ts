import { expect, it } from "vitest";
import {
  versionChanges,
  versionEqual,
  versionState,
  versionSummary,
  type VersionState,
} from "../src/agents/agent-versions.js";
import { sameShape } from "../src/agents/agent-validation.js";
import { HARNESS_BLOCKS, MEMORY_CATEGORIES } from "../src/agents/agent-data.js";
import { S } from "../src/strings.js";
import { identity, savedAgent } from "./agent-fixtures.js";

const state = (): VersionState => versionState(savedAgent());
const text = S.agents.versions;

it("ignores object key order and reports no changes for equal settings", () => {
  const a = state(),
    b = state();
  b.agent.identity = Object.fromEntries(
    Object.entries(a.agent.identity).reverse(),
  ) as typeof a.agent.identity;
  expect(sameShape).toBe(versionEqual);
  expect(versionEqual(a, b)).toBe(true);
  expect(versionEqual([], Array(1))).toBe(false);
  expect(versionChanges(a, b)).toEqual([]);
  expect(versionSummary([])).toBe(text.unchanged);
});

it.each([
  [
    "name",
    (v: VersionState) => {
      v.agent.identity.name = "Grace";
    },
  ],
  [
    "role",
    (v: VersionState) => {
      v.agent.identity.role = "Reviewer";
    },
  ],
  [
    "color",
    (v: VersionState) => {
      v.agent.identity.color = "green";
    },
  ],
  [
    "model",
    (v: VersionState) => {
      v.agent.backend.model = "claude-opus-5-5";
    },
  ],
  [
    "memory.enabled",
    (v: VersionState) => {
      v.agent.memory.enabled = true;
    },
  ],
  [
    "memory.seed",
    (v: VersionState) => {
      v.agent.memory.seed = "Seed";
    },
  ],
  [
    "tools.github.enabled",
    (v: VersionState) => {
      v.agent.tools.github.enabled = true;
    },
  ],
  [
    "tools.github.permission",
    (v: VersionState) => {
      v.agent.tools.github.permission = "write";
    },
  ],
  [
    "tools.canvas.enabled",
    (v: VersionState) => {
      v.agent.tools.canvas.enabled = true;
    },
  ],
  [
    "tools.files.enabled",
    (v: VersionState) => {
      v.agent.tools.files.enabled = true;
    },
  ],
  [
    "tools.files.directory",
    (v: VersionState) => {
      v.agent.tools.files.directory = "/fixture";
    },
  ],
  [
    "tools.web.enabled",
    (v: VersionState) => {
      v.agent.tools.web.enabled = true;
    },
  ],
  [
    "tools.terminal.permission",
    (v: VersionState) => {
      v.agent.tools.terminal.permission = "full";
    },
  ],
  [
    "tools.terminal.allowedCommands",
    (v: VersionState) => {
      v.agent.tools.terminal.allowedCommands = "npm test";
    },
  ],
] as const)("describes the %s setting", (field, edit) => {
  const a = state(),
    b = state();
  edit(b);
  const changes = versionChanges(a, b);
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({ field, label: expect.any(String), kind: "changed" });
  expect(changes[0].before).not.toEqual(changes[0].after);
  expect(versionSummary(changes)).toMatch(/^Changed /);
});

it("labels backend and model changes with readable names", () => {
  const a = state(),
    b = state();
  b.agent.backend = { id: "gpt", model: "gpt-4.1" };
  expect(versionChanges(a, b)).toMatchObject([
    { field: "backend", before: S.backend.names.claude, after: S.backend.names.gpt },
    { field: "model", before: S.backend.models.sonnet55, after: S.backend.models.gpt41 },
  ]);
});

it.each(HARNESS_BLOCKS)("diffs the %s harness block and keeps unchanged lines", (key) => {
  const a = state(),
    b = state();
  a.agent.harness[key] = "shared\nold";
  b.agent.harness[key] = "shared\nnew";
  expect(versionChanges(a, b)).toEqual([
    {
      field: `harness.${key}`,
      label: S.harness.blocks[key],
      kind: "changed",
      before: "shared\nold",
      after: "shared\nnew",
      diff: [
        { kind: "same", left: "shared", right: "shared" },
        { kind: "changed", left: "old", right: "new" },
      ],
    },
  ]);
  expect(versionChanges(a, b, false)[0].diff).toBeUndefined();
});

it.each(MEMORY_CATEGORIES)("describes the %s memory category", (key) => {
  const a = state(),
    b = state();
  b.agent.memory.categories[key] = true;
  expect(versionChanges(a, b)).toMatchObject([
    {
      field: `memory.${key}`,
      label: text.memoryCategory(S.memory.categories[key]),
      before: text.disabled,
      after: text.enabled,
    },
  ]);
});

it("lists skills and pinned paths added and removed without treating reordering as membership changes", () => {
  const a = state(),
    b = state();
  a.agent.skills = ["review", "debug"];
  b.agent.skills = ["testing", "debug", "study"];
  a.contextFiles = ["/old", "/same"];
  b.contextFiles = ["/same", "/new"];
  expect(versionChanges(a, b)).toMatchObject([
    {
      field: "skills",
      kind: "added",
      count: 2,
      after: `${S.skills.names.testing}\n${S.skills.names.study}`,
    },
    { field: "skills", kind: "removed", count: 1, before: S.skills.names.review },
    { field: "pinnedFiles", kind: "added", count: 1, after: "/new" },
    { field: "pinnedFiles", kind: "removed", count: 1, before: "/old" },
  ]);
  b.agent.skills = [...a.agent.skills].reverse();
  b.contextFiles = [...a.contextFiles].reverse();
  expect(versionChanges(a, b)).toEqual([]);
});

it("matches custom tools by name and diffs changes, additions and removals", () => {
  const a = state(),
    b = state();
  a.agent.tools.custom = [
    { id: "lookup", name: "lookup", description: "Read", type: "file", path: "/old" },
    { id: "remove", name: "remove", description: "Read", type: "file", path: "/gone" },
  ];
  b.agent.tools.custom = [
    { id: "new-id", name: "lookup", description: "Read new", type: "file", path: "/new" },
    { id: "add", name: "add", description: "Read", type: "file", path: "/added" },
  ];
  expect(versionChanges(a, b)).toMatchObject([
    {
      field: "custom.lookup",
      label: text.customTool("lookup"),
      kind: "changed",
      diff: expect.any(Array),
    },
    { field: "custom.remove", kind: "removed", after: "" },
    { field: "custom.add", kind: "added", before: "" },
  ]);
});

it("bounds line diffs and retains both full texts for the too-large hint", () => {
  const a = state(),
    b = state();
  a.agent.harness.does = "old\n".repeat(5001);
  b.agent.harness.does = "new";
  const [change] = versionChanges(a, b);
  expect(change.diff).toEqual({ tooLarge: true });
  expect(change.before).toBe(a.agent.harness.does);
  expect(change.after).toBe("new");
  a.agent.identity.name = "a".repeat(200);
  b.agent.identity.name = "b".repeat(200);
  expect(versionChanges(a, b)[0].diff).toEqual([
    { kind: "changed", left: a.agent.identity.name, right: b.agent.identity.name },
  ]);
});

it("limits summaries to three items and about 80 characters with an accurate remainder", () => {
  const a = state(),
    b = state();
  b.agent.identity = identity({ name: "Grace", role: "Review", color: "green" });
  b.agent.skills = ["debug", "testing"];
  expect(versionSummary(versionChanges(a, b))).toBe(
    "Changed name. Changed role. Changed color and 1 more.",
  );
  expect(versionSummary(versionChanges(a, b).slice(0, 3))).toBe(
    "Changed name. Changed role. Changed color.",
  );
  expect(versionSummary(versionChanges(a, b).slice(3))).toBe("Added 2 skills.");
  const changes = versionChanges(a, b).map((change) => ({
    ...change,
    label: "Long label ".repeat(20),
  }));
  const summary = versionSummary(changes);
  expect(summary.length).toBeLessThanOrEqual(80);
  expect(summary).toMatch(/and 3 more\.$/);
});

it("uses special summaries for first, before and restored versions", () => {
  expect(versionSummary([], { reason: "save" }, true)).toBe(text.first);
  expect(versionSummary([], { reason: "import" }, true)).toBe(text.first);
  expect(versionSummary([], { reason: "before" }, true)).toBe(text.beforeHistory);
  const restoredFrom = "2026-01-02T03:04:00.000Z";
  expect(versionSummary([], { reason: "restore", restoredFrom }, true)).toBe(
    text.restoredFrom(text.date(restoredFrom)),
  );
});
