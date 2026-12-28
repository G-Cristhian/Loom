import { S } from "../strings.js";
import type { AgentDraft } from "./agent.js";
import { escapeHarnessBody, harnessToConfig } from "./harness-config.js";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Everything the agent is told about itself: who it is, its harness and its attached skills. */
export function agentPrompt({ identity, harness, skills }: Pick<AgentDraft, "identity" | "harness" | "skills">): string {
  const text = S.agentPrompt;
  const about = [text.name(oneLine(identity.name)), identity.role.trim() && text.role(oneLine(identity.role)),
    identity.description.trim() && text.description(escapeHarnessBody(identity.description.trim()))].filter(Boolean);
  const attached = skills.map((id) => `## ${S.skills.names[id]}\n${S.skills.instructions[id]}`);
  return [`# ${text.heading}\n${about.join("\n")}`, harnessToConfig(harness),
    ...(attached.length ? [`# ${text.skills}\n${text.skillsIntro}`, ...attached] : [])].join("\n\n");
}
