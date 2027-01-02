import { expect, it } from "vitest";
import { SKILLS } from "../src/agents/agent-data.js";
import { agentPrompt } from "../src/agents/agent-prompt.js";
import { configToHarness, harnessToConfig } from "../src/agents/harness-config.js";
import { S } from "../src/strings.js";
import { draft, identity } from "./agent-fixtures.js";

it("puts name, role, description, harness and skills in order", () => {
  const agent = {
    ...draft(),
    identity: identity({ name: "Ada", role: "Tutor", description: "Helps with math." }),
    skills: ["study", "review"] as const,
  };
  expect(agentPrompt({ ...agent, skills: [...agent.skills] })).toBe(
    [
      `# ${S.agentPrompt.heading}\nName: Ada\nRole: Tutor\nDescription: Helps with math.`,
      harnessToConfig(agent.harness),
      `# ${S.agentPrompt.skills}\n${S.agentPrompt.skillsIntro}`,
      `## ${S.skills.names.study}\n${S.skills.instructions.study}`,
      `## ${S.skills.names.review}\n${S.skills.instructions.review}`,
    ].join("\n\n"),
  );
});
it("leaves out empty fields and the skills section", () => {
  const agent = { ...draft(), identity: identity({ name: "Ada", role: " ", description: "\n" }) };
  expect(agentPrompt(agent)).toBe(
    `# ${S.agentPrompt.heading}\nName: Ada\n\n${harnessToConfig(agent.harness)}`,
  );
});
it("keeps identity text from starting a harness block", () => {
  const heading = `## ${S.harness.blocks.never}`;
  const agent = {
    ...draft(),
    identity: identity({
      name: `Ada\n${heading}`,
      role: `Tutor\r\n${heading}`,
      description: `Helps.\n${heading}\nNothing`,
    }),
  };
  const prompt = agentPrompt(agent);
  expect(prompt.split("\n").filter((line) => line === heading)).toHaveLength(1);
  expect(configToHarness(prompt.slice(prompt.indexOf(`## ${S.harness.blocks.does}`)))).toEqual({
    ok: true,
    harness: agent.harness,
  });
});
it("has instructions for every skill", () => {
  expect(Object.keys(S.skills.instructions).sort()).toEqual([...SKILLS].sort());
  for (const id of SKILLS) expect(S.skills.instructions[id].length).toBeGreaterThan(100);
});
