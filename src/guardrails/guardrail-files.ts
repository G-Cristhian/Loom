import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GuardrailRule } from "./guardrails.js";

export async function prepareGuardrailDirectory(rules: readonly GuardrailRule[]) {
  const directory = await fs.mkdtemp(join(tmpdir(), "loom-guard-"));
  try {
    await fs.chmod(directory, 0o700);
    const path = join(directory, "rules.json");
    const bytes = Buffer.from(JSON.stringify(rules.filter((rule) => rule.enabled)));
    await fs.writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    return { directory, path, hash: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}

export function guardrailHookCommand(rulesFile: string, hash: string, binary = process.execPath,
  entry = fileURLToPath(new URL("../guardrail-hook.js", import.meta.url))) {
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  // Include the runtime's adjacent resources and the app's package.json/modules.
  return { command: `ELECTRON_RUN_AS_NODE=1 ${quote(binary)} ${quote(entry)} ${quote(rulesFile)} ${quote(hash)} || { printf '%s\\n' 'Guardrail check failed' >&2; exit 2; }`,
    readable: [dirname(binary), dirname(dirname(entry)), dirname(rulesFile)] };
}
