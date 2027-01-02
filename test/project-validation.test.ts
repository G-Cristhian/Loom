import { expect, it } from "vitest";
import { normalizeProject, normalizeSavedProject } from "../src/projects/project-validation.js";

const controls = Array.from({ length: 65 }, (_, index) =>
  String.fromCharCode(index < 32 ? index : index + 95),
);

it.each([
  ["other", "name", "Heading"],
  ["code", "framework", "TypeScript"],
  ["code", "repoUrl", "repo"],
  ["code", "localPath", "folder"],
  ["academic", "course", "History"],
  ["academic", "institution", "School"],
  ["academic", "dueDate", "2026-01-01"],
  ["academic", "canvasUrl", "course"],
  ["writing", "writingType", "blog"],
  ["writing", "audience", "Readers"],
])("rejects all control characters in the %s %s field before trimming", (type, key, text) => {
  for (const control of controls) {
    expect(() => normalizeProject({ type, name: "Name", [key]: control + text })).toThrow(
      "invalid",
    );
  }
});

it("rejects a name that injects Markdown headings", () => {
  expect(() => normalizeProject({ type: "other", name: "X\n\n## Additional context" })).toThrow(
    "invalid",
  );
});

it.each([
  ["other", "description"],
  ["academic", "brief"],
  ["research", "question"],
  ["research", "sources"],
  ["other", "additionalContext"],
] as const)(
  "allows newlines and tabs in %s %s but rejects carriage returns and other controls",
  (type, key) => {
    const text = "First line\n\tSecond line";
    expect(normalizeProject({ type, name: "Name", [key]: `  ${text}  ` })[key]).toBe(text);
    for (const control of controls.filter((value) => value !== "\n" && value !== "\t")) {
      expect(() =>
        normalizeProject({ type, name: "Name", [key]: "First" + control + "Second" }),
      ).toThrow("invalid");
    }
    expect(() => normalizeProject({ type, name: "Name", [key]: "First\r\nSecond" })).toThrow(
      "invalid",
    );
  },
);

it.each([
  undefined,
  0,
  "yesterday",
  "2026-01-01",
  "2026-01-01T00:00:00Z",
  "2026-01-01T01:00:00.000+01:00",
])("rejects a noncanonical saved creation date: %j", (createdAt) => {
  expect(() => normalizeSavedProject({ type: "other", name: "Name", createdAt })).toThrow(
    "invalid",
  );
});

it("accepts saved projects with and without a canonical update date", () => {
  const input = { type: "other", name: "Name", createdAt: "2026-01-01T00:00:00.000Z" };
  expect(normalizeSavedProject(input)).not.toHaveProperty("updatedAt");
  const updatedAt = "2026-02-01T12:00:00.000Z";
  expect(normalizeSavedProject({ ...input, updatedAt })).toMatchObject({ ...input, updatedAt });
});

it.each([
  null,
  0,
  "",
  "yesterday",
  "2026-01-01",
  "2026-01-01T00:00:00Z",
  "2026-01-01T01:00:00.000+01:00",
])("drops a noncanonical saved update date: %j", (updatedAt) => {
  expect(
    normalizeSavedProject({
      type: "other",
      name: "Name",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt,
    }),
  ).not.toHaveProperty("updatedAt");
});
