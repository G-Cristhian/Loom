import { expect, it } from "vitest";
import { claudeSession } from "../src/sessions/claude-session.js";
import { codexSession } from "../src/sessions/codex-session.js";
import { createAgentDraft } from "../src/agents/agent.js";
import { recoverAgent } from "../src/agents/agent-validation.js";
import type { TurnConfig } from "../src/sessions/session-adapter.js";

const cli = {
  status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
  resolve: async () => ({ command: "cli", env: {} }),
};
const base = { prompt: "instructions", model: "model", cwd: "/project" };
const cases: [NonNullable<TurnConfig["terminal"]>, string[], boolean][] = [
  [{ permission: "none", allowedCommands: "git" }, [], false],
  [
    { permission: "allowed", allowedCommands: "git, npm\nnode  cargo" },
    ["Bash(git:*)", "Bash(npm:*)", "Bash(node:*)", "Bash(cargo:*)"],
    false,
  ],
  [{ permission: "allowed", allowedCommands: " , \n" }, [], false],
  [{ permission: "full", allowedCommands: "" }, ["Bash"], true],
];
it.each(
  cases.flatMap(([terminal, bash, network]) =>
    [false, true].map((resume) => ({ terminal, bash, network, resume })),
  ),
)("builds Claude permissions $terminal.permission resume=$resume", ({ terminal, bash, resume }) => {
  const args = claudeSession(cli).args({
    ...base,
    terminal,
    ...(resume ? { cliSessionId: "id" } : {}),
  });
  const value = (key: string) => args[args.indexOf(key) + 1];
  const tools = [
    "Read",
    "Glob",
    "Grep",
    ...(terminal.permission === "none" ? [] : ["Write", "Edit"]),
  ];
  expect(value("--tools")).toBe([...tools, ...(bash.length ? ["Bash"] : [])].join(","));
  expect(value("--allowedTools")).toBe([...tools, ...bash].join(","));
  expect(value("--permission-prompts")).toBe("none");
  expect(args.includes("--resume")).toBe(resume);
});
it.each(
  cases.flatMap(([terminal, , network]) =>
    [false, true].map((resume) => ({ terminal, network, resume })),
  ),
)(
  "builds Codex permissions $terminal.permission resume=$resume",
  ({ terminal, network, resume }) => {
    const args = codexSession(cli).args({
      ...base,
      terminal,
      ...(resume ? { cliSessionId: "id" } : {}),
    });
    const mode = terminal.permission === "none" ? "read-only" : "workspace-write";
    expect(args).toContain(resume ? `sandbox_mode="${mode}"` : mode);
    expect(args).toContain(`sandbox_workspace_write.network_access=${network}`);
    expect(args.includes("-C")).toBe(!resume);
  },
);
it.each([false, true])("retains grading restrictions resume=%s", (resume) => {
  const config = {
    ...base,
    noTools: true,
    terminal: { permission: "full" as const, allowedCommands: "" },
    ...(resume ? { cliSessionId: "id" } : {}),
  };
  const claude = claudeSession(cli).args(config);
  expect(claude[claude.indexOf("--tools") + 1]).toBe("");
  expect(claude).not.toContain("--allowedTools");
  const codex = codexSession(cli).args(config);
  expect(codex).toContain(resume ? 'sandbox_mode="read-only"' : "read-only");
  expect(codex).toContain("sandbox_workspace_write.network_access=false");
});
it("does not interpret permission syntax in a command entry", () => {
  const args = claudeSession(cli).args({
    ...base,
    terminal: { permission: "allowed", allowedCommands: "git) Bash" },
  });
  expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Glob,Grep,Write,Edit,Bash(Bash:*)");
});

it("uses editable, shell-free launch permissions for new agents and preserves old saved agents", () => {
  const draft = createAgentDraft();
  expect(draft.tools.terminal).toEqual({ permission: "allowed", allowedCommands: "" });
  const claude = claudeSession(cli).args({ ...base, terminal: draft.tools.terminal });
  expect(claude[claude.indexOf("--tools") + 1]).toBe("Read,Glob,Grep,Write,Edit");
  expect(claude[claude.indexOf("--allowedTools") + 1]).toBe("Read,Glob,Grep,Write,Edit");
  const codex = codexSession(cli).args({ ...base, terminal: draft.tools.terminal });
  expect(codex).toContain("workspace-write");
  expect(codex).toContain("sandbox_workspace_write.network_access=false");
  const saved = { ...draft, id: "old", identity: { ...draft.identity, name: "Old" } };
  expect(
    recoverAgent({
      ...saved,
      tools: { ...saved.tools, terminal: { permission: "none", allowedCommands: "" } },
    })?.tools.terminal.permission,
  ).toBe("none");
  const { terminal: _terminal, ...oldTools } = saved.tools;
  expect(recoverAgent({ ...saved, tools: oldTools })?.tools.terminal.permission).toBe("none");
});
