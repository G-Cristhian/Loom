import { validTokenCount } from "./session-usage.js";
import type { SessionImageInput } from "./session-images.js";
import type { KnowledgeMatch } from "../knowledge-search.js";

export type RunnerEvent =
  | { type: "cliId"; id: unknown }
  | { type: "delta"; text: string; replace?: true }
  | { type: "usage"; tokensIn: number; tokensOut: number; model?: string }
  | { type: "done"; text?: string }
  | { type: "failed" };

export function usageEvents(tokensIn: unknown, tokensOut: unknown, model?: string): RunnerEvent[] {
  return validTokenCount(tokensIn) && validTokenCount(tokensOut)
    ? [{ type: "usage", tokensIn, tokensOut, ...(model === undefined ? {} : { model }) }] : [];
}
export interface TurnConfig {
  prompt: string; model: string; cwd: string; cliSessionId?: string;
  images?: SessionImageInput[]; imageDirectory?: string; imagePaths?: string[];
  knowledge?: KnowledgeMatch[];
}
export type CliResolution = { command: string; env: NodeJS.ProcessEnv } | { error: "notConnected" } | undefined;
export interface SessionAdapter {
  status(): Promise<{ installed: boolean; ready: boolean }>;
  resolve(): Promise<CliResolution>;
  args(config: TurnConfig): string[];
  input(text: string, config: TurnConfig): string;
  parse(line: string): RunnerEvent[];
}
