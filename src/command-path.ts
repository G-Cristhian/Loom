import type { ChildProcess, ExecFileException, ExecFileOptionsWithStringEncoding } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, resolve } from "node:path";

export type Exec = (command: string, args: string[], options: ExecFileOptionsWithStringEncoding,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void) => Pick<ChildProcess, "stdin">;

export function onPath(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const directory of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      // Windows programs are found by their .exe name. Batch files cannot be started without a shell.
      const file = resolve(directory, process.platform === "win32" && !extname(command) ? `${command}.exe` : command);
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next PATH entry. */ }
  }
}

export function validExecutable(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform === "win32" && extname(path).toLowerCase() !== ".exe") return false;
    accessSync(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch { return false; }
}
