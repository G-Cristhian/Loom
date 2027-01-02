import { describe, expect, it } from "vitest";
import { claudeSession } from "../src/sessions/claude-session.js";
import { codexSession } from "../src/sessions/codex-session.js";
import { geminiSession } from "../src/sessions/gemini-session.js";

const resolve = async () => ({ command: "/fake/bin/agent", env: {} });
const claude = claudeSession({
  resolve,
  status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
});
const codex = codexSession({
  resolve,
  status: async () => ({ installed: true, signedIn: true, method: "chatgpt" }),
});
const gemini = geminiSession({ resolve, status: async () => ({ installed: true, ready: true }) });
const providers = [
  {
    name: "Claude",
    adapter: claude,
    result: (usage: unknown, failed: boolean) => ({
      type: "result",
      subtype: failed ? "error" : "success",
      is_error: failed,
      result: "Answer",
      session_id: "thread",
      usage,
    }),
    done: [
      { type: "cliId", id: "thread" },
      { type: "done", text: "Answer" },
    ],
    failed: [{ type: "cliId", id: "thread" }, { type: "failed" }],
  },
  {
    name: "Codex",
    adapter: codex,
    result: (usage: unknown, failed: boolean) => ({
      type: failed ? "turn.failed" : "turn.completed",
      usage,
    }),
    done: [{ type: "done" }],
    failed: [{ type: "failed" }],
  },
  {
    name: "Gemini",
    adapter: gemini,
    result: (stats: unknown, failed: boolean) => ({
      type: "result",
      status: failed ? "error" : "success",
      stats,
    }),
    done: [{ type: "done" }],
    failed: [{ type: "failed" }],
  },
];

describe.each(providers)(
  "$name usage from fake result lines",
  ({ adapter, result, done, failed }) => {
    it.each([false, true])("emits usage before the terminal event, failed=%s", (isFailed) => {
      const expected = isFailed ? failed : done;
      const events = adapter.parse(
        JSON.stringify(result({ input_tokens: 12, output_tokens: 7 }, isFailed)),
      );
      expect(events).toEqual([
        ...expected.slice(0, -1),
        { type: "usage", tokensIn: 12, tokensOut: 7 },
        expected.at(-1),
      ]);
    });

    it("accepts explicitly reported zero counts", () => {
      expect(
        adapter.parse(JSON.stringify(result({ input_tokens: 0, output_tokens: 0 }, false))),
      ).toContainEqual({ type: "usage", tokensIn: 0, tokensOut: 0 });
    });

    it.each([undefined, null, false, "bad", [], {}, { input_tokens: 1 }, { output_tokens: 1 }])(
      "ignores missing or malformed usage %#",
      (usage) => {
        expect(adapter.parse(JSON.stringify(result(usage, false)))).toEqual(done);
        expect(adapter.parse(JSON.stringify(result(usage, true)))).toEqual(failed);
      },
    );

    for (const field of ["input_tokens", "output_tokens"]) {
      it.each([
        undefined,
        null,
        -1,
        "12",
        1.5,
        NaN,
        Infinity,
        -Infinity,
        1e300,
        Number.MAX_SAFE_INTEGER + 1,
        true,
        {},
        [],
      ])(`drops invalid ${field} %# without changing completion`, (value) => {
        const usage = { input_tokens: 12, output_tokens: 7, [field]: value };
        expect(adapter.parse(JSON.stringify(result(usage, false)))).toEqual(done);
        expect(adapter.parse(JSON.stringify(result(usage, true)))).toEqual(failed);
      });

      it(`drops a non-finite ${field} parsed from valid JSON`, () => {
        const line = JSON.stringify(
          result({ input_tokens: 12, output_tokens: 7, [field]: "overflow" }, false),
        ).replace('"overflow"', "1e400");
        expect(adapter.parse(line)).toEqual(done);
      });
    }
  },
);

it("preserves a retired Claude report, adds cache counts, and ignores the provider cost", () => {
  expect(
    claude.parse(
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "Answer",
        total_cost_usd: 999,
        usage: {
          input_tokens: 12,
          output_tokens: 7,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 3,
        },
        modelUsage: { "claude-sonnet-4-20250514": {} },
      }),
    ),
  ).toEqual([
    { type: "cliId", id: undefined },
    { type: "usage", tokensIn: 20, tokensOut: 7, model: "claude-sonnet-4-20250514" },
    { type: "done", text: "Answer" },
  ]);
});

for (const field of ["cache_creation_input_tokens", "cache_read_input_tokens"]) {
  it.each([null, -1, "2", 1.5, NaN, Infinity, 1e300, Number.MAX_SAFE_INTEGER + 1, false, {}])(
    `drops Claude usage with malformed ${field} %#`,
    (value) => {
      expect(
        claude.parse(
          JSON.stringify({
            type: "result",
            subtype: "error",
            usage: { input_tokens: 12, output_tokens: 7, [field]: value },
          }),
        ),
      ).toEqual([{ type: "cliId", id: undefined }, { type: "failed" }]);
    },
  );
}

it("drops Claude usage when valid cache counts add up to an unsafe integer", () => {
  expect(
    claude.parse(
      JSON.stringify({
        type: "result",
        subtype: "success",
        usage: {
          input_tokens: Number.MAX_SAFE_INTEGER,
          output_tokens: 7,
          cache_read_input_tokens: 1,
        },
      }),
    ),
  ).toEqual([
    { type: "cliId", id: undefined },
    { type: "done", text: undefined },
  ]);
});

it("does not add Codex cached input a second time or use a reported model", () => {
  expect(
    codex.parse(
      JSON.stringify({
        type: "turn.completed",
        model: "ignored",
        usage: { input_tokens: 12, output_tokens: 7, cached_input_tokens: 5 },
      }),
    ),
  ).toEqual([{ type: "usage", tokensIn: 12, tokensOut: 7 }, { type: "done" }]);
});

describe.each([
  {
    name: "Claude",
    adapter: claude,
    result: (models: unknown) => ({
      type: "result",
      subtype: "success",
      modelUsage: models,
      usage: { input_tokens: 12, output_tokens: 7 },
    }),
  },
  {
    name: "Gemini",
    adapter: gemini,
    result: (models: unknown) => ({
      type: "result",
      status: "success",
      stats: { input_tokens: 12, output_tokens: 7, models },
    }),
  },
])("$name reported models", ({ adapter, result }) => {
  it("uses a single model key", () => {
    expect(adapter.parse(JSON.stringify(result({ "reported-model": {} })))).toContainEqual({
      type: "usage",
      tokensIn: 12,
      tokensOut: 7,
      model: "reported-model",
    });
  });
  it.each([undefined, null, {}, [], ["model"], "model", { one: {}, two: {} }])(
    "leaves fallback to the turn configuration for models %#",
    (models) => {
      expect(adapter.parse(JSON.stringify(result(models)))).toContainEqual({
        type: "usage",
        tokensIn: 12,
        tokensOut: 7,
      });
    },
  );
});

it("parses each provider's tool events", () => {
  expect(
    claude.parse(
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "1", name: "Read", input: { path: "a" } }] },
      }),
    ),
  ).toEqual([{ type: "toolStart", id: "1", name: "Read", input: { path: "a" } }]);
  expect(
    claude.parse(
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] },
      }),
    ),
  ).toEqual([{ type: "toolEnd", id: "1", output: "ok" }]);
  expect(
    codex.parse(
      JSON.stringify({
        type: "item.completed",
        item: { id: "2", type: "command_execution", command: "ls", aggregated_output: "ok" },
      }),
    ),
  ).toEqual([
    { type: "toolStart", id: "2", name: "command_execution", input: "ls" },
    { type: "toolEnd", id: "2", output: "ok" },
  ]);
  expect(
    gemini.parse(
      JSON.stringify({ type: "tool_use", tool_id: "3", tool_name: "Read", parameters: "a" }),
    ),
  ).toEqual([{ type: "toolStart", id: "3", name: "Read", input: "a" }]);
  expect(gemini.parse(JSON.stringify({ type: "tool_result", tool_id: "3", output: "ok" }))).toEqual(
    [{ type: "toolEnd", id: "3", output: "ok" }],
  );
});
