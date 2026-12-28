import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import { withFileTimeout } from "./context-file-reader.js";

/** Keep timeout errors distinct for workflow and schedule resource checks. */
export async function checkProjectFolder(path: string, parentSignal?: AbortSignal): Promise<void> {
  await withFileTimeout(async (timeoutSignal) => {
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal;
    signal.throwIfAborted();
    if (!isAbsolute(path) || !(await fs.stat(path)).isDirectory()) throw new Error("Project folder unavailable");
    signal.throwIfAborted();
    await fs.access(path, constants.R_OK | constants.X_OK);
  });
}
