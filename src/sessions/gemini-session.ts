import { record } from "../record.js";
import { S } from "../strings.js";
import type { GeminiCli } from "../gemini-cli.js";
import { usageEvents, type SessionAdapter } from "./session-adapter.js";
import { singleUsageModel } from "./session-usage.js";

export class GeminiImagePathError extends Error {
  constructor() {
    super(S.sessions.images.commaPath);
  }
}

function imagePath(path: string): string {
  const normalized =
    process.platform === "win32" || /^(?:[A-Za-z]:\\|\\\\)/.test(path)
      ? path.replace(/\\/g, "/")
      : path;
  return normalized.replace(/[\s,;!?()[\]{}'"&|<>$*#~`\\]/g, "\\$&");
}

export function geminiSession(cli: Pick<GeminiCli, "status" | "resolve">): SessionAdapter {
  return {
    status: () => cli.status(),
    resolve: (noTools) => cli.resolve(noTools),
    args: ({ model, cliSessionId, imageDirectory }) => {
      if (imageDirectory?.includes(",")) throw new GeminiImagePathError();
      return [
        "--output-format",
        "stream-json",
        "--approval-mode",
        "plan",
        "--extensions",
        "none",
        "--model",
        model,
        ...(cliSessionId ? ["--resume", cliSessionId] : []),
        ...(imageDirectory ? ["--include-directories", imageDirectory] : []),
      ];
    },
    input: (text, { prompt, cliSessionId, imagePaths }) => {
      const escaped = prompt.replace(
        /^(\\*)<\/agent_instructions>(\r?)$/gm,
        "\\$1</agent_instructions>$2",
      );
      const input = cliSessionId
        ? text
        : `<agent_instructions>\n${escaped}\n</agent_instructions>\n\n${text}`;
      return (
        input +
        (imagePaths?.length
          ? "\n" + imagePaths.map((path) => `@${imagePath(path)}`).join("\n")
          : "")
      );
    },
    parse(line) {
      const value = record(JSON.parse(line));
      if (!value) return [];
      if (
        value.type === "tool_use" &&
        typeof value.tool_id === "string" &&
        typeof value.tool_name === "string"
      )
        return [
          { type: "toolStart", id: value.tool_id, name: value.tool_name, input: value.parameters },
        ];
      if (value.type === "tool_result" && typeof value.tool_id === "string")
        return [{ type: "toolEnd", id: value.tool_id, output: value.output }];
      if (value.type === "init") return [{ type: "cliId", id: value.session_id }];
      if (
        value.type === "message" &&
        value.role === "assistant" &&
        typeof value.content === "string"
      ) {
        return [
          {
            type: "delta",
            text: value.content,
            ...(value.delta === true ? {} : { replace: true }),
          },
        ];
      }
      if (value.type === "result" && (value.status === "success" || value.status === "error")) {
        const stats = record(value.stats);
        return [
          ...usageEvents(
            stats?.input_tokens,
            stats?.output_tokens,
            singleUsageModel(stats?.models),
          ),
          { type: value.status === "success" ? "done" : "failed" },
        ];
      }
      return [];
    },
  };
}
