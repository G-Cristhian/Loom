import { createHash } from "node:crypto";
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

export type KeyedKnowledgeMatch = KnowledgeMatch & { key: string };
export function freshMatches(matches: readonly KnowledgeMatch[], seenKeys: readonly string[]): { fresh: KeyedKnowledgeMatch[]; duplicates: number } {
  const seen = new Set(seenKeys), fresh: KeyedKnowledgeMatch[] = [];
  let duplicates = 0;
  for (const match of matches) {
    const key = createHash("sha256").update(match.text).digest("hex");
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key); fresh.push({ ...match, key });
  }
  return { fresh, duplicates };
}

/** Keep the highest-scoring whole chunks within the existing prompt budget. */
export function fitKnowledgeBlock<T extends KnowledgeMatch>(matches: readonly T[], base: string, platform: string,
  argument = (prompt: string) => prompt): { block: string; kept: T[] } {
  const kept = [...matches].sort((a, b) => b.score - a.score).slice(0, KNOWLEDGE_TOP_K);
  while (kept.length) {
    const block = knowledgeBlock(kept);
    if (promptSize(block + base, platform, argument) <= promptLimit(platform)) return { block, kept };
    kept.pop();
  }
  return { block: "", kept: [] };
}
