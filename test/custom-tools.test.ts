import fs from "node:fs/promises";
import { isAbsolute, join, posix, win32 } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { createAgentDraft } from "../src/agents/agent.js";
import { AGENT_TEMPLATES, createAgentTemplateDraft } from "../src/agents/agent-templates.js";
import { recoverAgent, validAgentInput } from "../src/agents/agent-validation.js";
import {
  customToolErrors,
  HTTP_METHODS,
  recoverCustomTools,
  type CustomTool,
} from "../src/tools/custom-tool.js";
import { draft, fakeKeychain, savedAgent } from "./agent-fixtures.js";

const path = join(tmpdir(), "fixture-tool");
const http: CustomTool = {
  id: "tool-id",
  name: "fetch_data",
  description: "Fetch data",
  type: "http",
  url: "http://127.0.0.1/",
  method: "GET",
  headers: [],
};
const script: CustomTool = {
  id: "script-id",
  name: "run_script",
  description: "Run script",
  type: "script",
  path,
  args: [],
};
const file: CustomTool = {
  id: "file-id",
  name: "read_file",
  description: "Read file",
  type: "file",
  path,
};
const withTools = (custom: unknown) => ({
  ...draft(),
  tools: { ...createAgentDraft().tools, custom },
});

it("defaults drafts, templates and old agents to independent empty custom tools", () => {
  expect(createAgentDraft().tools.custom).toEqual([]);
  expect(createAgentDraft().tools.custom).not.toBe(createAgentDraft().tools.custom);
  for (const template of AGENT_TEMPLATES)
    expect(createAgentTemplateDraft(template.id).tools.custom).toEqual([]);
  const old = savedAgent();
  delete (old.tools as Partial<typeof old.tools>).custom;
  expect(recoverAgent(old)?.tools.custom).toEqual([]);
});

it.each([
  http,
  script,
  file,
  ...HTTP_METHODS.map((method) => ({ ...http, method })),
  { ...http, name: "a0_-".repeat(10), description: " " + "a".repeat(500) + " " },
  { ...http, url: "https://127.0.0.1/" + "a".repeat(1982) },
  {
    ...http,
    headers: Array.from({ length: 20 }, (_, i) => ({
      name: `X-Test-${i}`,
      value: "v".repeat(2000),
    })),
  },
  { ...http, headers: [{ name: "!#$%&'*+-.^_`|~", value: "" }] },
  {
    ...script,
    path: path + "a".repeat(1000 - path.length),
    args: Array.from({ length: 20 }, () => "a".repeat(1000)),
  },
  { ...script, args: ["", "space value", "newline\nargument", "--flag=$value"] },
])("accepts a valid custom tool %#", (tool) => {
  expect(customToolErrors(tool, [], isAbsolute)).toEqual({});
  expect(validAgentInput(withTools([tool]))).toBe(true);
});

const invalid: unknown[] = [
  null,
  undefined,
  [],
  {},
  5,
  ...["", "Tool", "two words", "../tool", "x".repeat(65), "a--b", "-a", "a-", "id_1"].map((id) => ({
    ...http,
    id,
  })),
  ...["", "UPPER", "a b", "a.b", "a\n", "a".repeat(41), 5, null].map((name) => ({ ...http, name })),
  ...["", "   ", "x".repeat(501), null, 5].map((description) => ({ ...http, description })),
  ...[
    "",
    "/relative",
    "http:host",
    "file:///tmp/file",
    "ftp://127.0.0.1",
    "javascript:void(0)",
    "http://",
    "http://127.0.0.1/" + "a".repeat(2000),
    5,
  ].map((url) => ({ ...http, url })),
  ...["HEAD", "get", "OPTIONS", "", undefined].map((method) => ({ ...http, method })),
  ...[
    null,
    {},
    Array.from({ length: 21 }, () => ({ name: "X", value: "" })),
    [{ name: "", value: "v" }],
    ...["X Test", "X:Test", "é", "X\r", "X\n", "X\0"].map((name) => [{ name, value: "" }]),
    ...["a\r", "a\n", "v".repeat(2001), 2, null].map((value) => [{ name: "X", value }]),
    [{ name: "X", value: "v", extra: true }],
    [{ name: "X" }],
  ].map((headers) => ({ ...http, headers })),
  ...["relative", "", path + "a".repeat(1001), path + "\0", null].flatMap((path) => [
    { ...script, path },
    { ...file, path },
  ]),
  ...[null, {}, Array(21).fill("a"), ["a".repeat(1001)], ["a\0b"], [2]].map((args) => ({
    ...script,
    args,
  })),
  { ...file, type: "other" },
  { ...file, args: [] },
  { ...http, secret: "extra" },
];
it.each(invalid.map((tool, i) => [i, tool] as const))(
  "rejects invalid custom tool %i on save and drops it on recovery",
  (_index, tool) => {
    expect(validAgentInput(withTools([tool]))).toBe(false);
    expect(recoverCustomTools([tool], isAbsolute)).toEqual([]);
  },
);

it("enforces unique ids, unique names and the 20-tool limit without hiding valid recovered entries", () => {
  const tools = Array.from({ length: 20 }, (_, i) => ({
    ...file,
    id: `id-${i}`,
    name: `file_${i}`,
  }));
  expect(validAgentInput(withTools(tools))).toBe(true);
  for (const extra of [{ ...file, id: "id-0" }, { ...file, name: "file_0" }, file])
    expect(validAgentInput(withTools([...tools, extra]))).toBe(false);
  expect(validAgentInput(withTools([http, { ...file, id: http.id }]))).toBe(false);
  expect(validAgentInput(withTools([http, { ...file, name: http.name }]))).toBe(false);
  expect(
    recoverCustomTools(
      [http, null, { ...file, id: http.id }, { ...file, name: http.name }, file],
      isAbsolute,
    ),
  ).toEqual([http, file]);
  expect(recoverCustomTools([...tools, file], isAbsolute)).toEqual(tools);
  for (const custom of [undefined, null, {}, "tools"]) {
    expect(validAgentInput(withTools(custom))).toBe(false);
    expect(recoverAgent({ ...savedAgent(), tools: { custom } })?.tools.custom).toEqual([]);
  }
});

it("validates paths with the supplied platform path.isAbsolute", () => {
  for (const path of ["C:\\tools\\tool.exe", "\\\\server\\share\\file", "\\rooted"]) {
    expect(customToolErrors({ ...file, path }, [], win32.isAbsolute)).toEqual({});
    expect(customToolErrors({ ...file, path }, [], posix.isAbsolute)).toHaveProperty("path");
  }
  expect(customToolErrors({ ...file, path: "C:relative" }, [], win32.isAbsolute)).toHaveProperty(
    "path",
  );
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { force: true, recursive: true })));
});
it("persists only custom in tools.json, keeps header values in plain text, and recovers old and damaged files", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-custom-tools-"));
  roots.push(root);
  const keys = fakeKeychain();
  const store = new AgentFileStore(root, keys, root);
  await store.initialize();
  const input = draft();
  input.tools.custom = [
    { ...http, headers: [{ name: "X-Fixture", value: "plain-text-fixture" }] },
    script,
    file,
  ];
  const saved = await store.save(input);
  const toolPath = join(root, "agents", saved.id, "tools.json");
  expect(JSON.parse(await fs.readFile(toolPath, "utf8"))).toEqual(input.tools);
  expect((await store.get(saved.id))?.tools.custom).toEqual(input.tools.custom);
  expect(keys.set).not.toHaveBeenCalled();
  await expect(store.save(withTools([{ ...http, name: "bad name" }]))).rejects.toMatchObject({
    code: "invalid",
  });
  await fs.writeFile(
    toolPath,
    JSON.stringify({ ...input.tools, custom: [http, { ...file, path: "relative" }, file] }),
  );
  expect((await store.get(saved.id))?.tools.custom).toEqual([http, file]);
  const { custom: _custom, ...old } = input.tools;
  await fs.writeFile(toolPath, JSON.stringify(old));
  expect((await store.get(saved.id))?.tools.custom).toEqual([]);
});

it("rejects every header control character except tab on save and recovery", () => {
  for (const code of [
    ...Array.from({ length: 32 }, (_, i) => i),
    ...Array.from({ length: 33 }, (_, i) => i + 127),
  ]) {
    const tool = {
      ...http,
      headers: [{ name: "X-Fixture", value: `a${String.fromCharCode(code)}b` }],
    };
    expect(validAgentInput(withTools([tool])), `control ${code}`).toBe(code === 9);
    expect(recoverCustomTools([tool], isAbsolute)).toEqual(code === 9 ? [tool] : []);
  }
});
it("rejects header values that Node Headers cannot represent", () => {
  const tool = { ...http, headers: [{ name: "X-Fixture", value: "世界" }] };
  expect(() => new Headers(tool.headers.map(({ name, value }) => [name, value]))).toThrow();
  expect(validAgentInput(withTools([tool]))).toBe(false);
  expect(customToolErrors(tool, [], isAbsolute)).toHaveProperty("headers");
});
