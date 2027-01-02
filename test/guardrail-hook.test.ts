import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { checkToolInput, guardrailHookOutput } from "../src/guardrails/tool-guardrails.js";
import {
  guardrailHookCommand,
  prepareGuardrailDirectory,
} from "../src/guardrails/guardrail-files.js";
import type { GuardrailRule } from "../src/guardrails/guardrails.js";

const rule: GuardrailRule = {
  id: "one",
  name: "Private data",
  type: "phrase",
  pattern: "fictional-secret",
  action: "hold",
  enabled: true,
};
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const stdin = (input: unknown) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: input });
function denied(output: string) {
  expect(JSON.parse(output)).toMatchObject({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: expect.any(String),
    },
  });
  expect(output).not.toContain("fictional-secret");
}
it("prints nothing for safe tool input or disabled rules", () => {
  expect(guardrailHookOutput(stdin({ command: "echo safe" }), [rule])).toBe("");
  expect(guardrailHookOutput(stdin({ command: rule.pattern }), [{ ...rule, enabled: false }])).toBe(
    "",
  );
});
it.each(["flag", "hold"] as const)("denies %s rules with only the rule name", (action) => {
  const output = guardrailHookOutput(stdin({ command: `echo ${rule.pattern}` }), [
    { ...rule, action },
  ]);
  denied(output);
  expect(output).toContain(rule.name);
});
it.each(["command", "content", "new_string", "url", "other"])(
  "checks decoded %s strings as well as JSON",
  (field) => {
    const output = guardrailHookOutput(stdin({ nested: { [field]: 'a "quoted" value' } }), [
      { ...rule, pattern: 'a "quoted" value' },
    ]);
    denied(output);
    expect(output).toContain(rule.name);
  },
);
it("denies an incomplete check", () => {
  const output = guardrailHookOutput(stdin({ content: "x".repeat(9000) }), [
    { ...rule, type: "regex", pattern: "y+z" },
  ]);
  denied(output);
  expect(output).toContain("couldn't be fully checked");
});
it("keeps an incomplete result when JSON and decoded text hit the same rule", () => {
  const hits = checkToolInput({ content: "x".repeat(8180) }, [
    { ...rule, type: "regex", pattern: "x+" },
  ]);
  expect(hits).toHaveLength(1);
  expect(hits[0].incomplete).toBe(true);
});
it("checks original malformed custom tool text", () => {
  const input = '{"command":   "safe"';
  expect(checkToolInput(input, [{ ...rule, pattern: ':   "safe"' }], input)).toHaveLength(1);
});
it.each(["{bad", "null", "[]", "{}", '{"tool_input":null}', '{"tool_input":"bad"}'])(
  "fails closed for bad stdin %s",
  (input) => {
    denied(guardrailHookOutput(input, [rule]));
  },
);
it.each([
  null,
  {},
  [],
  [{ ...rule, type: "unknown" }],
  [{ ...rule, type: "regex", pattern: "(a+)+" }],
])("fails closed for invalid rules %j", (rules) => {
  denied(guardrailHookOutput(stdin({ command: "safe" }), rules));
});
it("accepts up to 200 effective rules with repeated ids and checks every rule", () => {
  const rules = Array.from({ length: 200 }, () => ({ ...rule }));
  expect(guardrailHookOutput(stdin({ command: "safe" }), rules)).toBe("");
  rules[199] = { ...rule, pattern: "last-match", name: "Last rule" };
  const output = guardrailHookOutput(stdin({ command: "last-match" }), rules);
  denied(output);
  expect(output).toContain("Last rule");
  expect(output).not.toContain("last-match");
  denied(guardrailHookOutput(stdin({ command: "safe" }), [...rules, rule]));
  denied(
    guardrailHookOutput(stdin({ command: "safe" }), [
      ...rules.slice(0, 199),
      { ...rule, enabled: "invalid" },
    ]),
  );
});
it("fails closed when rule inspection throws", () => {
  const rules = [
    {
      ...rule,
      get name(): string {
        throw new Error("fictional-secret");
      },
    },
  ];
  denied(guardrailHookOutput(stdin({}), rules));
});

let root: string, entry: string;
beforeAll(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-hook-test-"));
  const compiled = join(root, "compiled");
  await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)),
      "--project",
      fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
      "--outDir",
      compiled,
    ],
    { timeout: 15_000 },
  );
  await fs.writeFile(join(root, "package.json"), '{"type":"module"}');
  entry = join(compiled, "guardrail-hook.js");
}, 20_000);
afterAll(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
});
async function runProcess(command: string, args: string[], input: string) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, stderr, code }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
const runHook = (path: string, input: string, digest: string, script = entry) =>
  runProcess(process.execPath, [script, path, digest], input);
const failed = { stdout: "", stderr: "Guardrail check failed\n", code: 2 };
it("runs the compiled hook under node with a matching hash and fake stdin", async () => {
  const built = await import(
    pathToFileURL(join(root, "compiled", "guardrails", "guardrail-files.js")).href
  );
  expect(built.guardrailHookCommand("/tmp/fixture.json", "digest").command).toContain(`'${entry}'`);
  const path = join(root, "rules.json"),
    bytes = JSON.stringify([rule]);
  await fs.writeFile(path, bytes);
  expect(await runHook(path, stdin({ command: "safe" }), hash(bytes))).toEqual({
    stdout: "",
    stderr: "",
    code: 0,
  });
  for (const input of [stdin({ command: rule.pattern }), "{bad"]) {
    const result = await runHook(path, input, hash(bytes));
    denied(result.stdout);
    expect(result).toMatchObject({ code: 0, stderr: "" });
  }
});
it("fails closed for file and JSON errors even with a matching hash", async () => {
  const path = join(root, "bad-rules.json");
  await fs.writeFile(path, "{bad");
  expect(await runHook(path, stdin({}), hash("{bad"))).toEqual(failed);
  for (const contents of ["[]", JSON.stringify([{ ...rule, action: "invalid" }])]) {
    await fs.writeFile(path, contents);
    const result = await runHook(path, stdin({}), hash(contents));
    denied(result.stdout);
    expect(result).toMatchObject({ code: 0, stderr: "" });
  }
  for (const missing of [join(root, "missing.json"), root]) {
    expect(await runHook(missing, stdin({}), "digest")).toEqual(failed);
  }
});
it("denies rules replaced or changed after the command was built", async () => {
  const path = join(root, "tampered.json"),
    original = JSON.stringify([rule]);
  for (const replacement of [
    "[]",
    JSON.stringify([{ ...rule, pattern: "different" }]),
    original + "\n",
  ]) {
    await fs.writeFile(path, replacement);
    expect(await runHook(path, stdin({ command: "safe" }), hash(original))).toEqual(failed);
  }
});
it("denies module import failures inside the hook", async () => {
  const isolated = join(root, "isolated-hook.js");
  await fs.copyFile(entry, isolated);
  expect(await runHook("unused", stdin({}), "digest", isolated)).toEqual(failed);
});
it("shell-quotes paths and the hash and runs with spaces, quotes and shell metacharacters", async () => {
  const binary = join(root, "node ' $(unused)"),
    rules = join(root, "rules ' $(unused).json");
  const alias = join(root, "entry ' $(unused).js"),
    bytes = JSON.stringify([rule]);
  await fs.symlink(entry, alias);
  await fs.symlink(process.execPath, binary);
  await fs.writeFile(rules, bytes);
  const hook = guardrailHookCommand(rules, hash(bytes), binary, alias);
  expect(hook.command).toContain("ELECTRON_RUN_AS_NODE=1");
  expect(hook.command).toContain(
    `'${hash(bytes)}' || { printf '%s\\n' 'Guardrail check failed' >&2; exit 2; }`,
  );
  expect(await runProcess("/bin/sh", ["-c", hook.command], stdin({ command: "safe" }))).toEqual({
    stdout: "",
    stderr: "",
    code: 0,
  });
});
it.each(["nonzero", "crash", "missing script", "missing binary"])(
  "turns a hook %s into exit 2",
  async (failure) => {
    const script = join(root, `failure-${failure}.js`);
    if (failure === "nonzero") await fs.writeFile(script, "process.exitCode = 7;");
    if (failure === "crash") await fs.writeFile(script, "throw new Error('fixture crash');");
    const binary = failure === "missing binary" ? join(root, "missing-node") : process.execPath;
    const hook = guardrailHookCommand("unused", "digest", binary, script);
    const result = await runProcess("/bin/sh", ["-c", hook.command], "");
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Guardrail check failed\n");
  },
);
it("resolves the emitted entry relative to its module and exposes its runtime and modules", () => {
  expect(guardrailHookCommand("/tmp/rules.json", "digest").command).toContain(
    fileURLToPath(new URL("../src/guardrail-hook.js", import.meta.url)),
  );
  expect(
    guardrailHookCommand(
      "/tmp/rules.json",
      "digest",
      "/tmp/Loom/loom",
      "/tmp/Loom/dist/guardrail-hook.js",
    ).readable,
  ).toEqual(["/tmp/Loom", "/tmp/Loom", "/tmp"]);
});
it("creates a private rules file containing enabled rules only", async () => {
  const files = await prepareGuardrailDirectory([
    rule,
    { ...rule, id: "disabled", enabled: false },
  ]);
  try {
    expect(files.directory).toMatch(/[/\\]loom-guard-[^/\\]+$/);
    expect((await fs.stat(files.directory)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(files.path)).mode & 0o777).toBe(0o600);
    const bytes = await fs.readFile(files.path);
    expect(JSON.parse(bytes.toString("utf8"))).toEqual([rule]);
    expect(files.hash).toBe(hash(bytes));
  } finally {
    await fs.rm(files.directory, { recursive: true, force: true });
  }
});
it("removes the private directory if writing its rules fails", async () => {
  const allocate = vi.spyOn(fs, "mkdtemp"),
    write = vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("fixture failure"));
  try {
    await expect(prepareGuardrailDirectory([rule])).rejects.toThrow("fixture failure");
    const directory = await allocate.mock.results[0].value;
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    allocate.mockRestore();
    write.mockRestore();
  }
});
