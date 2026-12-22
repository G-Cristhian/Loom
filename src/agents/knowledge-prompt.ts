import type { KnowledgeMatch } from "../knowledge-search.js";
import { S } from "../strings.js";
import { promptLimit, promptSize } from "./agent-memory.js";
import { escapeBlockBody } from "./harness-config.js";
import { KNOWLEDGE_TOP_K } from "./knowledge-limits.js";

export function knowledgeBlock(matches: readonly KnowledgeMatch[]): string {
  if (!matches.length) return "";
  const chunks = matches.map(({ file, text }) => {
    const source = S.knowledgePrompt.source(file.replace(/[\r\n\u2028\u2029]+/g, " "));
    const escaped = escapeBlockBody(text, "knowledge");
    return `## ${source}\n${escaped}`;
  });
  return `<knowledge>\n# ${S.knowledgePrompt.heading}\n${S.knowledgePrompt.intro}\n\n${chunks.join("\n\n")}\n</knowledge>\n\n`;
}

/** Keep the highest-scoring whole chunks within the existing prompt budget. */
export function fitKnowledgeMatches(matches: readonly KnowledgeMatch[], base: string, platform: string,
  argument = (prompt: string) => prompt): { block: string; count: number; kept: KnowledgeMatch[] } {
  const kept = [...matches].sort((a, b) => b.score - a.score).slice(0, KNOWLEDGE_TOP_K);
  while (kept.length) {
    const block = knowledgeBlock(kept);
    if (promptSize(block + base, platform, argument) <= promptLimit(platform)) return { block, count: kept.length, kept };
    kept.pop();
  }
  return { block: "", count: 0, kept: [] };
}

export function fitKnowledgeBlock(matches: readonly KnowledgeMatch[], base: string, platform: string,
  argument = (prompt: string) => prompt): { block: string; count: number } {
  const { block, count } = fitKnowledgeMatches(matches, base, platform, argument);
  return { block, count };
}
