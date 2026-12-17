import type { ScheduleTrigger } from "./schedule.js";
import { S } from "../strings.js";

// The renderer supplies the validated English preview, keeping cronstrue out of the main process.
export function triggerSummary(trigger: ScheduleTrigger, cronText: string = S.schedules.cronInvalid): string {
  if (trigger.kind === "interval") return S.schedules.summary[trigger.unit](trigger.every);
  return cronText.length > 30 ? cronText.slice(0, 29) + "…" : cronText;
}
