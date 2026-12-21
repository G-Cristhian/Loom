import { S } from "../strings.js";

/** Inclusive boundaries, including single steps and invalid drafts with a trailing flag. */
export function parallelGroups(steps: readonly { parallel?: true }[]): { start: number; end: number }[] {
  const groups: { start: number; end: number }[] = [];
  for (let start = 0; start < steps.length;) {
    let end = start;
    while (end < steps.length - 1 && steps[end].parallel) end++;
    groups.push({ start, end });
    start = end + 1;
  }
  return groups;
}

export function parallelOutput(responses: readonly string[], start: number): string {
  return responses.length === 1 ? responses[0]
    : responses.map((response, offset) => `${S.workflows.parallel.output(start + offset + 1)}\n${response}`).join("\n\n");
}
