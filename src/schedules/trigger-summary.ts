import type { ScheduleTrigger } from "./schedule.js";
import { S } from "../strings.js";

// The renderer supplies the validated English preview, keeping cronstrue out of the main process.
export function triggerSummary(trigger: ScheduleTrigger, describeCron: (expression: string) => string | null): string {
  if (trigger.kind === "interval") return S.schedules.summary[trigger.unit](trigger.every);
  const cronText = describeCron(trigger.expression) ?? S.schedules.cronInvalid;
  return cronText.length > 30 ? cronText.slice(0, 29) + "…" : cronText;
}
