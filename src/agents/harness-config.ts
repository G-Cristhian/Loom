import { S } from "../strings.js";
import { HARNESS_BLOCKS } from "./agent-data.js";
import type { Harness } from "./agent.js";

const headingKey = (line: string) => HARNESS_BLOCKS.find((key) => line === `## ${S.harness.blocks[key]}`);

function mapLines(text: string, transform: (line: string) => string): string {
  return text.split(/(\r?\n)/).map((line, index) => index % 2 ? line : transform(line)).join("");
}

export function escapeHarnessBody(text: string): string {
  return mapLines(text, (line) => headingKey(line.replace(/^\\+/, "")) ? `\\${line}` : line);
}

export function escapeBlockBody(text: string, tag: "memory" | "previous-session" | "knowledge"): string {
  return escapeHarnessBody(text).replace(new RegExp(String.raw`^(\\*)</${tag}>(\r?)$`, "gm"), `\\$1</${tag}>$2`);
}

export function harnessToConfig(harness: Harness): string {
  return HARNESS_BLOCKS.map((key) => {
    const body = escapeHarnessBody(harness[key]);
    return `## ${S.harness.blocks[key]}\n${body}`;
  }).join("\n\n");
}

export type ConfigResult = { ok: true; harness: Harness } | { ok: false; error: string };

export function configToHarness(config: string): ConfigResult {
  const headings = [...config.matchAll(/^## [^\r\n]*(?:\r?\n|$)/gm)]
    .filter((match) => headingKey(match[0].replace(/\r?\n$/, "")));
  const invalid: ConfigResult = { ok: false, error: S.harness.rawError };
  if (headings.length !== HARNESS_BLOCKS.length || config.slice(0, headings[0].index).trim()) return invalid;

  const harness: Partial<Harness> = {};
  for (const [index, heading] of headings.entries()) {
    const key = headingKey(heading[0].replace(/\r?\n$/, ""))!;
    if (key in harness) return invalid;
    const next = headings[index + 1];
    let body = config.slice(heading.index + heading[0].length, next?.index);
    // Generated blocks use two separator line endings; preserve other whitespace.
    if (next) {
      const newline = heading[0].endsWith("\r\n") ? "\r\n" : "\n";
      if (body.endsWith(newline + newline)) body = body.slice(0, -2 * newline.length);
      else if (body.endsWith(newline)) body = body.slice(0, -newline.length);
    }
    harness[key] = mapLines(body, (line) => line.startsWith("\\") && headingKey(line.replace(/^\\+/, "")) ? line.slice(1) : line);
  }
  return { ok: true, harness: harness as Harness };
}
