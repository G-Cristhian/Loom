import {
  backendFor,
  type AgentColor,
  type AgentIcon,
  type BackendId,
} from "../../src/agents/agent-data.js";
import { agentPrompt } from "../../src/agents/agent-prompt.js";
import { createAgentDraft, type AgentDraft, type SavedAgent } from "../../src/agents/agent.js";
import type { LoomBridge } from "../../src/bridge.js";
import type { ItemType } from "../../src/item-types.js";
import type { SavedProject } from "../../src/projects/project.js";
import type { ScheduleRun, ScheduleView } from "../../src/schedules/schedule.js";
import { sessionSummary, type Session, type SessionEvent } from "../../src/sessions/session.js";
import {
  foldSessionSearchText,
  matchSessionSearch,
  sessionSearchDocument,
} from "../../src/sessions/session-search.js";
import { VISIT_KEY } from "../src/lib/storage-keys.js";
import type { SavedTeam } from "../../src/teams/team.js";
import type { SavedWorkflow, WorkflowRun } from "../../src/workflows/workflow.js";

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
function nextAt(hour: number, minute: number): string {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  if (date.getTime() <= Date.now()) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

function agent(
  id: string,
  name: string,
  role: string,
  description: string,
  color: AgentColor,
  icon: AgentIcon,
  backend: BackendId,
  model: string,
): SavedAgent {
  return {
    ...createAgentDraft(),
    id,
    identity: { name, role, description, color, icon, cover: "" },
    backend: backendFor(backend, model),
    createdAt: ago(200),
    updatedAt: ago(24),
    hasApiKey: false,
    contextFiles: [],
    folder: `sample/${id}`,
  };
}
const agents = [
  agent(
    "ada",
    "Ada",
    "Researcher",
    "Finds sources and summarizes evidence.",
    "blue",
    "telescope",
    "claude",
    "claude-opus-5-5",
  ),
  agent(
    "atlas",
    "Atlas",
    "Developer",
    "Writes code and reviews changes.",
    "green",
    "code",
    "codex",
    "gpt-6.2-sol",
  ),
  agent(
    "nova",
    "Nova",
    "Writer",
    "Drafts and refines content.",
    "violet",
    "feather",
    "gemini",
    "gemini-3.8-flash",
  ),
];
const project = (
  id: string,
  name: string,
  type: ItemType,
  members: string[],
  hours: number,
  details: Partial<SavedProject>,
): SavedProject => ({
  id,
  name,
  type,
  agents: members,
  contextFiles: [],
  additionalContext: "",
  ...details,
  createdAt: ago(500),
  updatedAt: ago(hours),
});
const projects = [
  project("loom", "Loom", "code", ["ada", "atlas", "nova"], 0, {
    description: "Build, iterate, and ship the core Loom platform and developer experience.",
    framework: "TypeScript / React",
    repoUrl: "https://github.com/example/loom",
    contextFiles: ["C:\\Projects\\Loom\\README.md", "C:\\Projects\\Loom\\docs\\architecture.md"],
  }),
  project("thesis-research", "Thesis Research", "academic", ["ada", "nova"], 24, {
    course: "Human-AI Interaction",
    brief: "Research, analyze, and synthesize sources for a thesis on human-AI collaboration.",
  }),
  project("product-launch", "Product Launch", "writing", ["nova"], 120, { audience: "Customers" }),
];
const team = (
  id: string,
  name: string,
  type: ItemType,
  description: string,
  members: string[],
): SavedTeam => ({
  id,
  name,
  type,
  description,
  members: members.map((agentSlug, index) => ({
    agentSlug,
    roleLabel: index ? "Contributor" : "Coordinator",
  })),
  createdAt: ago(300),
});
const teams = [
  team(
    "product",
    "Product",
    "code",
    "Build and ship core product experiences, tooling, and platforms.",
    ["ada", "atlas", "nova"],
  ),
  team(
    "research",
    "Research",
    "research",
    "Explore ideas, run experiments, and turn insights into opportunities.",
    ["ada", "nova"],
  ),
];

function session(
  id: string,
  title: string,
  agentId: string,
  agentBackend: Session["agentBackend"],
  hours: number,
  projectId: string,
  failed?: true,
): Session {
  return {
    id,
    title,
    projectId,
    agentId,
    agentBackend,
    agentName: agents.find((item) => item.id === agentId)!.identity.name,
    createdAt: ago(hours + 0.1),
    updatedAt: ago(hours),
    usage: { tokensIn: 48_200, tokensOut: 6_900, model: "sample", estimatedCost: 0.41 },
    messages: [
      { id: `${id}-1`, role: "user", text: title, createdAt: ago(hours + 0.1) },
      {
        id: `${id}-2`,
        role: "agent",
        text: "This is a sample reply.",
        createdAt: ago(hours),
        ...(failed ? { failed } : {}),
      },
    ],
  };
}
const sessions = [
  session("feedback", "Analyze Q4 feedback", "ada", "claude", 1, "thesis-research"),
  session("prototype", "Build API prototype", "atlas", "codex", 0, "loom"),
  session("announcement", "Draft launch announcement", "nova", "gemini", 3, "product-launch"),
];
const schedule = (id: string, name: string, agentId: string, expression: string): ScheduleView => ({
  id,
  name,
  agentId,
  prompt: name,
  enabled: true,
  trigger: { kind: "cron", expression },
  createdAt: ago(100),
  updatedAt: ago(100),
});
const schedules = [
  schedule("summary", "Run research summary", "ada", "0 10 * * *"),
  schedule("docs", "Update product docs", "nova", "30 13 * * *"),
  schedule("tests", "Execute test suite", "atlas", "0 16 * * *"),
];
const nextRuns: Record<string, () => string> = {
  summary: () => nextAt(10, 0),
  docs: () => nextAt(13, 30),
  tests: () => nextAt(16, 0),
};
const failedRun: ScheduleRun = {
  id: "failed-run",
  startedAt: ago(5.1),
  finishedAt: ago(5),
  status: "failed",
  prompt: "Update product docs",
  error: "The agent did not answer in time.",
};
const workflows: SavedWorkflow[] = [
  {
    id: "release-notes",
    name: "Release notes",
    createdAt: ago(90),
    updatedAt: ago(90),
    steps: [
      { id: "draft", agentId: "nova", prompt: "Draft the release notes.", pauseForReview: true },
      {
        id: "check",
        agentId: "ada",
        prompt: "Check the facts in {{output}}",
        pauseForReview: false,
      },
    ],
  },
];
let pausedRun: WorkflowRun = {
  id: "paused-run",
  startedAt: ago(0.5),
  status: "paused",
  steps: [
    {
      stepId: "draft",
      agentId: "nova",
      prompt: "Draft the release notes.",
      pauseForReview: true,
      status: "done",
      response: "This is a sample draft.",
    },
    { stepId: "check", agentId: "ada", prompt: "Check the facts in {{output}}", status: "pending" },
  ],
};

const scheduleRuns: Record<string, ScheduleRun[]> = {
  docs: [failedRun],
  tests: [
    {
      id: "good-run",
      startedAt: ago(2.6),
      finishedAt: ago(2.5),
      status: "ran",
      prompt: "Execute test suite",
      response: "All tests passed.",
    },
  ],
};
const skippedRuns: Record<string, string> = {};
if (!localStorage.getItem(VISIT_KEY)?.includes("since")) {
  localStorage.setItem(
    VISIT_KEY,
    JSON.stringify({ started: Date.now() - 5 * HOUR, seen: Date.now() - 4 * HOUR }),
  );
}
const listeners: Record<string, Set<(value: unknown) => void>> = {};
const emit = (event: string, value: unknown) =>
  listeners[event]?.forEach((callback) => callback(value));
function finishPausedRun(status: "done" | "stopped") {
  pausedRun = { ...pausedRun, status, finishedAt: ago(0) };
  emit("workflows.onRunChanged", { workflowId: "release-notes", run: pausedRun });
  return { ok: true };
}

const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? "{}") as object;
const PROFILE = "loom-preview-profile";
const SETTINGS = "loom-preview-settings";
function store(key: string, changes: object) {
  const next = { ...stored(key), ...changes };
  localStorage.setItem(key, JSON.stringify(next));
  return next;
}
const connected = {
  installed: true,
  signedIn: true,
  tokenSaved: false,
  connected: true,
  keychainAvailable: true,
};

let finishTest = () => {};
const values: Record<string, (...args: never[]) => unknown> = {
  "agents.list": () => agents,
  "projects.list": () => projects,
  "teams.list": () => teams,
  "schedules.list": () => schedules,
  "workflows.list": () => workflows,
  "workflows.listRuns": () => [pausedRun],
  "workflows.continueRun": () => finishPausedRun("done"),
  "workflows.stopRun": () => finishPausedRun("stopped"),
  "schedules.runNow": (id: string) => {
    scheduleRuns[id] = [
      {
        id: `run-${Date.now()}`,
        startedAt: ago(0),
        finishedAt: ago(0),
        status: "ran",
        prompt: id,
        response: "This is a sample reply.",
      },
      ...(scheduleRuns[id] ?? []),
    ];
    emit("schedules.onRunsChanged", id);
    return { ok: true };
  },
  "schedules.skipNext": (id: string, slot: string) => {
    skippedRuns[id] = slot;
    return { ok: true, slot };
  },
  "schedules.listRuns": (id: string) => scheduleRuns[id] ?? [],
  "templates.list": () => [
    { id: "review.md", name: "Review", text: "Review these changes.", updatedAt: ago(48) },
  ],
  "sessions.list": () => sessions.map((item) => sessionSummary(item)),
  "guardrails.listHeld": () => [
    {
      id: "sample-held",
      agentId: "ada",
      agentName: "Ada",
      source: "Research summary",
      createdAt: ago(1),
      response:
        "Sample response awaiting review. Check the source material and confirm that this summary is appropriate to deliver.",
      rules: ["Review before delivery"],
      deliveries: {},
    },
  ],
  "browserAccess.get": () => ({ enabled: false, network: "local", port: 4318, urls: [] }),
  "sessions.trace": (id: string) => ({
    version: 1,
    sessionId: id,
    startedAt: ago(1),
    end: { reason: "finished" },
    steps: [
      { kind: "model", startedAt: ago(1), durationMs: 3200, tokensIn: 1240, tokensOut: 480 },
      {
        kind: "tool",
        name: "Read context",
        input: "Sample project notes",
        output: "Project context loaded.",
        startedAt: ago(1),
        durationMs: 120,
      },
    ],
  }),
  "sessions.get": (id: string) => sessions.find((item) => item.id === id),
  "sessions.search": (query: string) => ({
    more: false,
    results: sessions.flatMap(
      (item) =>
        matchSessionSearch(sessionSearchDocument(item), foldSessionSearchText(query.trim())) ?? [],
    ),
  }),
  "contextFiles.status": (_scope: string, id: string) =>
    (projects.find((item) => item.id === id)?.contextFiles ?? []).map((path, index) => ({
      path,
      state: "ok",
      size: 12_700 * (index + 1),
      modifiedAt: ago(500),
    })),
  "sessions.test": (draft: AgentDraft) =>
    new Promise((resolve) => {
      finishTest = () => resolve(undefined);
      setTimeout(
        () =>
          resolve({
            text: "This is a **sample reply**. The desktop app sends your prompt to the real model.",
            prompt: agentPrompt(draft),
          }),
        1500,
      );
    }),
  "sessions.stopTest": () => {
    finishTest();
    return null;
  },
  "schedules.status": (id: string) => ({
    running: false,
    nextRun: nextRuns[id]?.(),
    skippedRun: skippedRuns[id],
  }),
  "schedules.keychainAvailable": () => true,
  "schedules.notificationsSupported": () => true,
  "agents.readMemory": () => ({ text: "", overLimit: false }),
  "agents.versions": () => ({ versions: [], skipped: 0 }),
  "agents.knowledgeBaseStatus": () => ({ state: "none" }),
  "agents.checkKnowledgeBase": () => ({ state: "none" }),
  "claude.status": () => connected,
  "codex.status": () => connected,
  "gemini.status": () => connected,
  "share.status": () => null,
  "profile.get": () => stored(PROFILE),
  "profile.save": (changes: object) => store(PROFILE, changes),
  "profile.storage": () => ({
    sessions: 0,
    agents: 0,
    projects: 0,
    teams: 0,
    templates: 0,
    schedules: 0,
    workflows: 0,
    total: 0,
  }),
  "settings.get": () => ({ theme: "dark", ...stored(SETTINGS) }),
  "settings.setTheme": (theme: string) => store(SETTINGS, { theme }),
  "settings.info": () => ({
    version: "preview",
    dataFolder: "Sample data",
    platform: "win32",
    cli: { claude: {}, codex: {}, gemini: {} },
  }),
};

function onSessionEvent(callback: (event: SessionEvent) => void) {
  const timer = setTimeout(() => callback({ sessionId: "prototype", type: "started" }), 0);
  return () => clearTimeout(timer);
}
window.loom = new Proxy(
  {},
  {
    get: (_, area: string) =>
      area === "isWebBrowser"
        ? undefined
        : new Proxy(
            {},
            {
              get: (_, name: string | symbol) => {
                if (typeof name === "symbol") return undefined;
                if (area === "sessions" && name === "onEvent") return onSessionEvent;
                if (/^on[A-Z]/.test(name))
                  return (callback: (value: unknown) => void) => {
                    const group = (listeners[`${area}.${name}`] ??= new Set());
                    group.add(callback);
                    return () => {
                      group.delete(callback);
                    };
                  };
                return async (...args: never[]) => {
                  const value = await values[`${area}.${name}`]?.(...args);
                  return value === undefined ? { ok: false, code: "storage" } : { ok: true, value };
                };
              },
            },
          ),
  },
) as LoomBridge;
