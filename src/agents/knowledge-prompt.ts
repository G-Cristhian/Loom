import type { KnowledgeMatch } from "../knowledge-search.js";
import { S } from "../strings.js";
import { promptLimit, promptSize } from "./agent-memory.js";
import { escapeHarnessBody } from "./harness-config.js";

export function knowledgeBlock(matches: readonly KnowledgeMatch[]): string {
  if (!matches.length) return "";
  const chunks = [...matches].sort((a, b) => b.score - a.score).map(({ file, text }) => {
    const source = S.knowledgePrompt.source(file.replace(/[\r\n\u2028\u2029]+/g, " "));
    const escaped = escapeHarnessBody(text).replace(/^(\\*)<\/knowledge>(\r?)$/gm, "\\$1</knowledge>$2");
    return `## ${source}\n${escaped}`;
  });
  return `<knowledge>\n# ${S.knowledgePrompt.heading}\n${S.knowledgePrompt.intro}\n\n${chunks.join("\n\n")}\n</knowledge>\n\n`;
}

/** Keep the highest-scoring whole chunks within the existing prompt budget. */
export function fitKnowledgeBlock(matches: readonly KnowledgeMatch[], base: string, platform: string,
  argument = (prompt: string) => prompt): { block: string; count: number } {
  const kept = [...matches].sort((a, b) => b.score - a.score).slice(0, 5);
  while (kept.length) {
    const block = knowledgeBlock(kept);
    if (promptSize(block + base, platform, argument) <= promptLimit(platform)) return { block, count: kept.length };
    kept.pop();
  }
  return { block: "", count: 0 };
}
