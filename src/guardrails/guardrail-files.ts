import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GuardrailRule } from "./guardrails.js";

export async function prepareGuardrailDirectory(rules: readonly GuardrailRule[]) {
  const directory = await fs.mkdtemp(join(tmpdir(), "loom-guard-"));
  try {
    await fs.chmod(directory, 0o700);
    const path = join(directory, "rules.json");
    await fs.writeFile(path, JSON.stringify(rules.filter((rule) => rule.enabled)), { mode: 0o600, flag: "wx" });
    return { directory, path };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}

export function guardrailHookCommand(rulesFile: string, binary = process.execPath,
  entry = fileURLToPath(new URL("../guardrail-hook.js", import.meta.url))) {
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  // Include the runtime's adjacent resources and the app's package.json/modules.
  // Electron can read an ASAR entry in Node mode; mount the archive, not its virtual directories.
  const archive = entry.match(/^(.*\.asar)[\\/]/)?.[1];
  return { command: `ELECTRON_RUN_AS_NODE=1 ${quote(binary)} ${quote(entry)} ${quote(rulesFile)}`,
    readable: [dirname(binary), archive ?? dirname(dirname(entry)), dirname(rulesFile)] };
}
