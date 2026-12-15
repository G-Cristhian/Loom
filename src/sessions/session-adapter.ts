export type RunnerEvent =
  | { type: "cliId"; id: unknown }
  | { type: "delta"; text: string; replace?: true }
  | { type: "done"; text?: string }
  | { type: "failed" };
export interface TurnConfig { prompt: string; model: string; cwd: string; cliSessionId?: string }
export interface SessionAdapter {
  status(): Promise<{ installed: boolean; ready: boolean }>;
  resolve(): Promise<{ command: string; env: NodeJS.ProcessEnv } | undefined>;
  args(config: TurnConfig): string[];
  input(text: string): string;
  parse(line: string): RunnerEvent[];
}
