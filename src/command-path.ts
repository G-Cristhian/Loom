import type { ChildProcess, ExecFileException, ExecFileOptionsWithStringEncoding } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";

export type Exec = (command: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void) => Pick<ChildProcess, "stdin">;

export function onPath(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const directory of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      const file = resolve(directory, command);
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next PATH entry. */ }
  }
}
