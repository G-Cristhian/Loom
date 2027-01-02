import { join } from "node:path";
import { AgentFileStore } from "../src/agent-files.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { WorkflowFileStore } from "../src/workflow-files.js";
import { buildExport } from "../src/agents/agent-transfer.js";
import { savedAgent, fakeKeychain, identity } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";
import { workflowInput, workflowStep } from "./workflow-fixtures.js";

export function transferFile() {
  const agents = [
    savedAgent(),
    savedAgent({
      id: "grace",
      identity: identity({ name: "Grace", role: "Review", color: "green" }),
    }),
  ];
  const schedules = [
    { ...scheduleInput(), id: "daily-review", createdAt: scheduleDate, updatedAt: scheduleDate },
  ];
  const workflows = [
    { ...workflowInput(), id: "review-workflow", createdAt: scheduleDate, updatedAt: scheduleDate },
    {
      ...workflowInput({
        name: "Together",
        steps: [workflowStep(), workflowStep({ id: "second", agentId: "grace" })],
      }),
      id: "together",
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
    },
  ];
  return {
    agents,
    schedules,
    workflows,
    ...buildExport(agents, schedules, workflows, scheduleDate),
  };
}
export async function transferStores(root: string) {
  const keychain = fakeKeychain();
  const agents = new AgentFileStore(root, keychain, join(root, "fake-home"));
  await agents.initialize();
  const schedules = new ScheduleFileStore(root, { keychain });
  await schedules.initialize();
  const workflows = new WorkflowFileStore(
    root,
    (id) => agents.has(id),
    async () => false,
    () => false,
  );
  await workflows.initialize();
  return { root, agents, schedules, workflows, keychain };
}
