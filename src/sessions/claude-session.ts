import { record } from "../record.js";
import { permissions } from "./permissions.js";
import type { ClaudeCli } from "../claude-cli.js";
import { usageEvents, type RunnerEvent, type SessionAdapter } from "./session-adapter.js";
import { singleUsageModel, validTokenCount } from "./session-usage.js";

export function claudeSession(cli: Pick<ClaudeCli, "status" | "resolve">): SessionAdapter {
  return {
    async status() {
      const status = await cli.status();
      return { installed: status.installed, ready: status.signedIn || status.tokenSaved };
    },
    resolve: () => cli.resolve(),
    args: ({ prompt, model, cliSessionId, guardrailHook, ...config }) => [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--system-prompt",
      prompt,
      "--model",
      model,
      "--restricted",
      ...(guardrailHook ? ["--disable-slash-commands"] : ["--safe-mode"]),
      "--strict-mcp-config",
      ...permissions(config).claude,
      ...(cliSessionId ? ["--resume", cliSessionId] : []),
      ...(guardrailHook
        ? [
            "--settings",
            JSON.stringify({
              hooks: {
                PreToolUse: [
                  {
                    matcher: "*",
                    hooks: [{ type: "command", command: guardrailHook, timeout: 10 }],
                  },
                ],
              },
            }),
          ]
        : []),
    ],
    input: (text, { images }) =>
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: images?.length
            ? [
                ...images.map((image) => ({
                  type: "image",
                  source: { type: "base64", media_type: image.type, data: image.data },
                })),
                { type: "text", text },
              ]
            : text,
        },
      }) + "\n",
    parse(line) {
      const value = record(JSON.parse(line));
      const events: RunnerEvent[] = [];
      if (!value) return events;
      const content = record(value.message)?.content;
      const blocks = Array.isArray(content) ? content.map(record) : [];
      if (value.type === "assistant") {
        for (const block of blocks) {
          if (block?.type === "tool_use")
            events.push({ type: "toolStart", id: block.id, name: block.name, input: block.input });
        }
      }
      if (value.type === "user") {
        for (const block of blocks) {
          if (block?.type === "tool_result")
            events.push({ type: "toolEnd", id: block.tool_use_id, output: block.content });
        }
      }
      if ((value.type === "system" && value.subtype === "init") || value.type === "result")
        events.push({ type: "cliId", id: value.session_id });
      if (value.type === "stream_event") {
        const event = record(value.event);
        const delta = record(event?.delta);
        if (
          event?.type === "content_block_delta" &&
          delta?.type === "text_delta" &&
          typeof delta.text === "string"
        ) {
          events.push({ type: "delta", text: delta.text });
        }
      }
      if (value.type === "result") {
        const usage = record(value.usage);
        const input = usage?.input_tokens;
        const creation =
          usage?.cache_creation_input_tokens === undefined ? 0 : usage.cache_creation_input_tokens;
        const read =
          usage?.cache_read_input_tokens === undefined ? 0 : usage.cache_read_input_tokens;
        if (validTokenCount(input) && validTokenCount(creation) && validTokenCount(read)) {
          events.push(
            ...usageEvents(
              input + creation + read,
              usage?.output_tokens,
              singleUsageModel(value.modelUsage),
            ),
          );
        }
        events.push(
          value.is_error === true || value.subtype !== "success"
            ? { type: "failed" }
            : { type: "done", text: typeof value.result === "string" ? value.result : undefined },
        );
      }
      return events;
    },
  };
}
