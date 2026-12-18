import { expect, it } from "vitest";
import { geminiSession } from "../src/sessions/gemini-session.js";

const adapter = geminiSession({
  status: async () => ({ installed: true, ready: true }),
  resolve: async () => ({ command: "/fake/bin/gemini", env: {} }),
});

const config = { prompt: "Agent instructions\nWith another line", model: "gemini-3.8-flash", cwd: "/fake/workspace" };
const id = "38fe339a-c008-467b-9055-665f770c3f04";

it("uses exact headless plan-mode args with no prompt or key for new and resumed turns", () => {
  const args = ["--output-format", "stream-json", "--approval-mode", "plan", "--extensions", "none", "--model", "gemini-3.8-flash"];
  expect(adapter.args(config)).toEqual(args);
  expect(adapter.args({ ...config, cliSessionId: id })).toEqual([...args, "--resume", id]);
  for (const argv of [adapter.args(config), adapter.args({ ...config, cliSessionId: id })]) {
    expect(argv.join(" ")).not.toContain(config.prompt);
    expect(argv.join(" ")).not.toContain("test-key-123");
  }
});

it("wraps instructions in stdin only on the first turn", () => {
  expect(adapter.input("First question", config)).toBe(`<agent_instructions>\n${config.prompt}\n</agent_instructions>\n\nFirst question`);
  expect(adapter.input("Next question", { ...config, cliSessionId: id })).toBe("Next question");
});

it.each([
  [{ type: "init", session_id: id, model: config.model }, [{ type: "cliId", id }]],
  [{ type: "message", role: "assistant", content: "Part", delta: true }, [{ type: "delta", text: "Part" }]],
  [{ type: "message", role: "assistant", content: "More" }, [{ type: "delta", text: "More", replace: true }]],
  [{ type: "message", role: "assistant", content: "Full", delta: false }, [{ type: "delta", text: "Full", replace: true }]],
  [{ type: "result", status: "success" }, [{ type: "done" }]],
  [{ type: "result", status: "error" }, [{ type: "failed" }]],
])("parses supported event %#", (value, events) => {
  expect(adapter.parse(JSON.stringify(value))).toEqual(events);
});

it.each([null, false, 42, "text", [], {}, { type: "message", role: "user", content: "question" },
  { type: "message", role: "assistant", content: {} }, { type: "message", content: "missing role" },
  { type: "tool_use" }, { type: "tool_result" }, { type: "error", severity: "warning" },
  { type: "error", severity: "error" }, { type: "result", status: "unknown" }])("ignores unsupported event %#", (value) => {
  expect(adapter.parse(JSON.stringify(value))).toEqual([]);
});

it.each(["", "{", "raw output"])("leaves malformed JSON %j to the runner's existing line guard", (line) => {
  expect(() => adapter.parse(line)).toThrow(SyntaxError);
});

it.each(["success", "error"])("ignores input/output stats aliases on a %s result", (status) => {
  expect(adapter.parse(JSON.stringify({ type: "result", status, stats: { input: 12, output: 7, models: { "gemini-3.8-flash": {} } } })))
    .toEqual([{ type: status === "success" ? "done" : "failed" }]);
});

it("prefers input_tokens/output_tokens when both stats spellings are present", () => {
  expect(adapter.parse(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 12, output_tokens: 7, input: 100, output: 200 } })))
    .toEqual([{ type: "usage", tokensIn: 12, tokensOut: 7 }, { type: "done" }]);
});

for (const field of ["input_tokens", "output_tokens"]) {
  it.each([undefined, null, -1, "12", NaN, Infinity, 1.5])(`drops malformed stats.${field} %# even with valid aliases`, (value) => {
    expect(adapter.parse(JSON.stringify({ type: "result", status: "success",
      stats: { input_tokens: 12, output_tokens: 7, input: 12, output: 7, [field]: value } })))
      .toEqual([{ type: "done" }]);
  });
}

it.each([null, -1, "12", 1.5])("does not replace invalid canonical stats with valid aliases %#", (input_tokens) => {
  expect(adapter.parse(JSON.stringify({ type: "result", status: "success", stats: { input_tokens, output_tokens: 7, input: 12, output: 7 } })))
    .toEqual([{ type: "done" }]);
});
