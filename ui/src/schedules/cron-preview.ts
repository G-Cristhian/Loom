// The package root exports dist/cronstrue.js, which includes English only.
import cronstrue from "cronstrue";
import { normalizeCron, validCron } from "../../../src/schedules/cron.js";

export function cronPreview(expression: string): string | null {
  if (!validCron(expression)) return null;
  try { return cronstrue.toString(normalizeCron(expression), { locale: "en", throwExceptionOnParseError: true }); }
  catch { return null; }
}
