import { KnowledgeLimits } from "./agents/knowledge-limits.js";
import { contextBridge, ipcRenderer } from "electron";
import type { SessionErrorCode } from "./sessions/session.js";
import type { LoomBridge } from "./bridge.js";

const sessionErrorCodes = [
  "unsupported",
  "notInstalled",
  "notConnected",
  "failed",
  "timeout",
  "busy",
  "continuationTooLarge",
  "importedReviewRequired",
  "projectFolderUnavailable",
] satisfies readonly SessionErrorCode[];

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !/[^a-z0-9-]|--|^-|-$/.test(value) &&
    value.length > 0 &&
    value.replace(/-(?:[2-9]|[1-9][0-9]+)$/, "").length <= 64
  );
}
function validSessionEvent(input: unknown): input is import("./sessions/session.js").SessionEvent {
  if (!input || typeof input !== "object") return false;
  const e = input as Record<string, unknown>;
  if (!validId(e.sessionId)) return false;
  if (e.type === "started") return true;
  if (e.type === "delta")
    return (
      typeof e.text === "string" &&
      e.text.length <= 200_000 &&
      (e.replace === undefined || e.replace === true)
    );
  if (e.type === "error") return sessionErrorCodes.includes(e.code as SessionErrorCode);
  if ((e.type !== "done" && e.type !== "message") || !e.message || typeof e.message !== "object")
    return false;
  const m = e.message as Record<string, unknown>;
  if (
    !validId(m.id) ||
    typeof m.text !== "string" ||
    typeof m.createdAt !== "string" ||
    !Number.isFinite(Date.parse(m.createdAt))
  )
    return false;
  if (m.role === "notice") return !!m.text.trim() && m.text.length <= 1000;
  if (m.role === "agent")
    return (
      !!m.text.trim() && m.text.length <= 200_000 && (m.failed === undefined || m.failed === true)
    );
  if (e.type === "message" && m.role === "tool") {
    const tool = m.tool as Record<string, unknown> | undefined;
    return (
      m.text.length <= 200_000 &&
      !!tool &&
      typeof tool === "object" &&
      typeof tool.name === "string"
    );
  }
  return false;
}
function validKnowledgeEvent(
  value: unknown,
): value is import("./agents/knowledge-index.js").KnowledgeBaseEvent {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  if (!validId(e.agentId)) return false;
  const count = (n: unknown, max = KnowledgeLimits.MAX_KNOWLEDGE_CHUNKS) =>
    Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
  if (["none", "notIndexed", "failed"].includes(e.state as string)) return true;
  if (e.state === "indexing")
    return (
      ["reading", "model", "embedding"].includes(e.phase as string) &&
      count(
        e.done,
        e.phase === "reading"
          ? KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES
          : KnowledgeLimits.MAX_KNOWLEDGE_CHUNKS,
      ) &&
      count(
        e.total,
        e.phase === "reading"
          ? KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES
          : KnowledgeLimits.MAX_KNOWLEDGE_CHUNKS,
      ) &&
      (e.done as number) <= (e.total as number) &&
      (e.downloading === undefined || (e.phase === "model" && typeof e.downloading === "boolean"))
    );
  return (
    (e.state === "chunked" || e.state === "indexed") &&
    (e.embedError === undefined ||
      (e.state === "chunked" &&
        ["download", "unavailable", "save"].includes(e.embedError as string))) &&
    count(e.files, KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES) &&
    count(e.chunks) &&
    count(e.noText, KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES) &&
    count(e.tooLarge, KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES) &&
    count(e.error, KnowledgeLimits.MAX_KNOWLEDGE_BASE_FILES) &&
    (e.noText as number) + (e.tooLarge as number) + (e.error as number) <= (e.files as number) &&
    typeof e.updatedAt === "string" &&
    Number.isFinite(Date.parse(e.updatedAt)) &&
    typeof e.truncated === "boolean"
  );
}
const bridge: LoomBridge = {
  browserAccess: {
    get: () => ipcRenderer.invoke("browserAccess:get"),
    set: (value) => ipcRenderer.invoke("browserAccess:set", value),
    newPasscode: () => ipcRenderer.invoke("browserAccess:newPasscode"),
    createLink: () => ipcRenderer.invoke("browserAccess:createLink"),
    revealPasscode: () => ipcRenderer.invoke("browserAccess:revealPasscode"),
    onChanged: (callback) => {
      const listener = (_event: unknown, value: import("./bridge.js").BrowserAccessStatus) =>
        callback(value);
      ipcRenderer.on("browserAccess:changed", listener);
      return () => {
        ipcRenderer.removeListener("browserAccess:changed", listener);
      };
    },
  },
  agentTests: {
    list: (id) => ipcRenderer.invoke("agentTests:list", id),
    save: (id, cases) => ipcRenderer.invoke("agentTests:save", id, cases),
    history: (id) => ipcRenderer.invoke("agentTests:history", id),
    run: (id, cases) => ipcRenderer.invoke("agentTests:run", id, cases),
    status: (id) => ipcRenderer.invoke("agentTests:status", id),
    cancel: (id) => ipcRenderer.invoke("agentTests:cancel", id),
    onProgress: (callback) => {
      const listener = (
        _event: unknown,
        value: {
          agentId: string;
          run: import("./agent-tests/agent-tests.js").TestRun;
          running: boolean;
          total: number;
        },
      ) => callback(value);
      ipcRenderer.on("agentTests:progress", listener);
      return () => {
        ipcRenderer.removeListener("agentTests:progress", listener);
      };
    },
  },
  guardrails: {
    validateRegex: (pattern) => ipcRenderer.invoke("guardrails:validateRegex", pattern),
    saveAgentRules: (id, rules) => ipcRenderer.invoke("guardrails:saveAgentRules", id, rules),
    onHeldChanged: (callback) => {
      const listener = () => callback();
      ipcRenderer.on("guardrails:heldChanged", listener);
      return () => {
        ipcRenderer.removeListener("guardrails:heldChanged", listener);
      };
    },
    listHeld: () => ipcRenderer.invoke("guardrails:listHeld"),
    approve: (id) => ipcRenderer.invoke("guardrails:approve", id),
    discard: (id) => ipcRenderer.invoke("guardrails:discard", id),
  },
  links: { open: (url) => ipcRenderer.invoke("links:open", url) },
  editor: {
    list: (id, dir) => ipcRenderer.invoke("editor:list", id, dir),
    read: (id, path) => ipcRenderer.invoke("editor:read", id, path),
    write: (id, path, content, version, force = false) =>
      ipcRenderer.invoke("editor:write", id, path, content, version, force),
  },
  profile: {
    get: () => ipcRenderer.invoke("profile:get"),
    save: (changes) => ipcRenderer.invoke("profile:save", changes),
    storage: () => ipcRenderer.invoke("profile:storage"),
    export: () => ipcRenderer.invoke("profile:export"),
  },
  settings: {
    get: () => ipcRenderer.invoke("settings:get"),
    setGuardrails: (rules) => ipcRenderer.invoke("settings:setGuardrails", rules),
    setTheme: (theme) => ipcRenderer.invoke("settings:setTheme", theme),
    chooseCliPath: (backend) => ipcRenderer.invoke("settings:chooseCliPath", backend),
    resetCliPath: (backend) => ipcRenderer.invoke("settings:resetCliPath", backend),
    info: () => ipcRenderer.invoke("settings:info"),
    openDataFolder: () => ipcRenderer.invoke("settings:openDataFolder"),
    openReleases: () => ipcRenderer.invoke("settings:openReleases"),
  },
  agents: {
    versions: (id) => ipcRenderer.invoke("agents:versions", id),
    version: (id, file) => ipcRenderer.invoke("agents:version", id, file),
    restore: (id, file) => ipcRenderer.invoke("agents:restore", id, file),
    export: (id) => ipcRenderer.invoke("agents:export", id),
    pickImport: () => ipcRenderer.invoke("agents:pickImport"),
    previewImport: (text) => ipcRenderer.invoke("agents:previewImport", text),
    import: (text, choices) => ipcRenderer.invoke("agents:import", text, choices),
    list: () => ipcRenderer.invoke("agents:list"),
    save: (agent, apiKey) => ipcRenderer.invoke("agents:save", agent, apiKey),
    delete: (id) => ipcRenderer.invoke("agents:delete", id),
    readMemory: (id) => ipcRenderer.invoke("agents:readMemory", id),
    saveMemory: (id, text) => ipcRenderer.invoke("agents:saveMemory", id, text),
    addContextFiles: (id) => ipcRenderer.invoke("agents:addContextFiles", id),
    removeContextFile: (id, path) => ipcRenderer.invoke("agents:removeContextFile", id, path),
    chooseKnowledgeBase: (id) => ipcRenderer.invoke("agents:chooseKnowledgeBase", id),
    removeKnowledgeBase: (id) => ipcRenderer.invoke("agents:removeKnowledgeBase", id),
    knowledgeBaseFiles: (id) => ipcRenderer.invoke("agents:knowledgeBaseFiles", id),
    knowledgeBaseStatus: (id) => ipcRenderer.invoke("agents:knowledgeBaseStatus", id),
    checkKnowledgeBase: (id) => ipcRenderer.invoke("agents:checkKnowledgeBase", id),
    reindexKnowledgeBase: (id) => ipcRenderer.invoke("agents:reindexKnowledgeBase", id),
    onKnowledgeBaseChanged: (callback) => {
      const listener = (_event: unknown, value: unknown) => {
        if (validKnowledgeEvent(value)) callback(value);
      };
      ipcRenderer.on("agents:knowledgeBaseChanged", listener);
      return () => {
        ipcRenderer.removeListener("agents:knowledgeBaseChanged", listener);
      };
    },
  },
  projects: {
    list: () => ipcRenderer.invoke("projects:list"),
    create: (input) => ipcRenderer.invoke("projects:create", input),
    update: (id, input) => ipcRenderer.invoke("projects:update", id, input),
    setAgents: (id, agentIds) => ipcRenderer.invoke("projects:setAgents", id, agentIds),
    delete: (id) => ipcRenderer.invoke("projects:delete", id),
    addContextFiles: (id) => ipcRenderer.invoke("projects:addContextFiles", id),
    removeContextFile: (id, path) => ipcRenderer.invoke("projects:removeContextFile", id, path),
  },
  templates: {
    list: () => ipcRenderer.invoke("templates:list"),
    save: (input, id) => ipcRenderer.invoke("templates:save", input, id),
    delete: (id) => ipcRenderer.invoke("templates:delete", id),
  },
  workflows: {
    list: () => ipcRenderer.invoke("workflows:list"),
    create: (input) => ipcRenderer.invoke("workflows:create", input),
    update: (id, input) => ipcRenderer.invoke("workflows:update", id, input),
    delete: (id) => ipcRenderer.invoke("workflows:delete", id),
    run: (id) => ipcRenderer.invoke("workflows:run", id),
    continueRun: (id, runId) => ipcRenderer.invoke("workflows:continue", id, runId),
    stopRun: (id, runId) => ipcRenderer.invoke("workflows:stop", id, runId),
    listRuns: (id) => ipcRenderer.invoke("workflows:listRuns", id),
    onRunChanged: (callback) => {
      const listener = (_event: unknown, input: unknown) => {
        if (!input || typeof input !== "object") return;
        const change = input as import("./workflows/workflow.js").WorkflowRunChanged;
        if (
          validId(change.workflowId) &&
          change.run &&
          validId(change.run.id) &&
          Array.isArray(change.run.steps) &&
          ["running", "paused", "done", "failed", "stopped"].includes(change.run.status)
        )
          callback(change);
      };
      ipcRenderer.on("workflows:run-changed", listener);
      return () => {
        ipcRenderer.removeListener("workflows:run-changed", listener);
      };
    },
  },
  schedules: {
    chooseFolder: () => ipcRenderer.invoke("schedules:chooseFolder"),
    notificationsSupported: () => ipcRenderer.invoke("schedules:notificationsSupported"),
    keychainAvailable: () => ipcRenderer.invoke("schedules:keychainAvailable"),
    onOpen: (callback) => {
      const listener = (_event: unknown, id: unknown) => {
        if (id === null || validId(id)) callback(id);
      };
      ipcRenderer.on("schedules:open", listener);
      return () => {
        ipcRenderer.removeListener("schedules:open", listener);
      };
    },
    list: () => ipcRenderer.invoke("schedules:list"),
    create: (input) => ipcRenderer.invoke("schedules:create", input),
    update: (id, input) => ipcRenderer.invoke("schedules:update", id, input),
    setEnabled: (id, enabled) => ipcRenderer.invoke("schedules:setEnabled", id, enabled),
    delete: (id) => ipcRenderer.invoke("schedules:delete", id),
    listRuns: (id) => ipcRenderer.invoke("schedules:listRuns", id),
    runNow: (id) => ipcRenderer.invoke("schedules:runNow", id),
    skipNext: (id, expectedSlot) => ipcRenderer.invoke("schedules:skipNext", id, expectedSlot),
    status: (id) => ipcRenderer.invoke("schedules:status", id),
    onStatusChanged: (callback) => {
      const listener = (_event: unknown, id: unknown) => {
        if (validId(id)) callback(id);
      };
      ipcRenderer.on("schedules:statusChanged", listener);
      return () => {
        ipcRenderer.removeListener("schedules:statusChanged", listener);
      };
    },
    onRunsChanged: (callback) => {
      const listener = (_event: unknown, id: unknown) => {
        if (validId(id)) callback(id);
      };
      ipcRenderer.on("schedules:runsChanged", listener);
      return () => {
        ipcRenderer.removeListener("schedules:runsChanged", listener);
      };
    },
  },
  teams: {
    start: (id, text, projectId) => ipcRenderer.invoke("teams:start", id, text, projectId),
    list: () => ipcRenderer.invoke("teams:list"),
    create: (input) => ipcRenderer.invoke("teams:create", input),
    update: (id, input) => ipcRenderer.invoke("teams:update", id, input),
    delete: (id) => ipcRenderer.invoke("teams:delete", id),
  },
  contextFiles: { status: (scope, id) => ipcRenderer.invoke("contextFiles:status", scope, id) },
  claude: {
    folderLock: () => ipcRenderer.invoke("claude:folderLock"),
    status: () => ipcRenderer.invoke("claude:status"),
    login: () => ipcRenderer.invoke("claude:login"),
    cancelLogin: () => ipcRenderer.invoke("claude:cancelLogin"),
    saveToken: (token) => ipcRenderer.invoke("claude:saveToken", token),
    removeToken: () => ipcRenderer.invoke("claude:removeToken"),
    openInstallGuide: () => ipcRenderer.invoke("claude:openInstallGuide"),
  },
  share: {
    start: (input) => ipcRenderer.invoke("share:start", input),
    stop: () => ipcRenderer.invoke("share:stop"),
    status: () => ipcRenderer.invoke("share:status"),
    onChanged: (callback) => {
      const listener = (_event: unknown, input: unknown) => {
        if (input === null) {
          callback(null);
          return;
        }
        if (!input || typeof input !== "object") return;
        const status = input as import("./sessions/session-share.js").SessionShareStatus;
        if (
          validId(status.sessionId) &&
          typeof status.title === "string" &&
          typeof status.url === "string" &&
          Number.isInteger(status.port) &&
          status.port >= 1024 &&
          status.port <= 65535 &&
          new RegExp(`^http://127[.]0[.]0[.]1:${status.port}/s/[A-Za-z0-9_-]{43}$`).test(status.url)
        )
          callback(status);
      };
      ipcRenderer.on("share:changed", listener);
      return () => {
        ipcRenderer.removeListener("share:changed", listener);
      };
    },
  },
  sessions: {
    clear: () => ipcRenderer.invoke("sessions:clear"),
    list: () => ipcRenderer.invoke("sessions:list"),
    search: (query) => ipcRenderer.invoke("sessions:search", query),
    get: (id) => ipcRenderer.invoke("sessions:get", id),
    trace: (id) => ipcRenderer.invoke("sessions:trace", id),
    export: (input) => ipcRenderer.invoke("sessions:export", input),
    setTags: (id, tags) => ipcRenderer.invoke("sessions:setTags", id, tags),
    attachment: (id, file) => ipcRenderer.invoke("sessions:attachment", id, file),
    updateMemory: (id) => ipcRenderer.invoke("sessions:updateMemory", id),
    send: (id, input) => ipcRenderer.invoke("sessions:send", id, input),
    stop: (id) => ipcRenderer.invoke("sessions:stop", id),
    test: (agent, text) => ipcRenderer.invoke("sessions:test", agent, text),
    stopTest: () => ipcRenderer.invoke("sessions:stopTest"),
    onEvent: (callback) => {
      const listener = (_event: unknown, value: unknown) => {
        if (validSessionEvent(value)) callback(value);
      };
      ipcRenderer.on("sessions:event", listener);
      return () => {
        ipcRenderer.removeListener("sessions:event", listener);
      };
    },
  },
  codex: {
    models: () => ipcRenderer.invoke("codex:models"),
    status: () => ipcRenderer.invoke("codex:status"),
    login: () => ipcRenderer.invoke("codex:login"),
    cancelLogin: () => ipcRenderer.invoke("codex:cancelLogin"),
    logout: () => ipcRenderer.invoke("codex:logout"),
    openInstallGuide: () => ipcRenderer.invoke("codex:openInstallGuide"),
  },
  gemini: {
    status: () => ipcRenderer.invoke("gemini:status"),
    save: (value) => ipcRenderer.invoke("gemini:save", value),
    remove: () => ipcRenderer.invoke("gemini:remove"),
    openKeyPage: () => ipcRenderer.invoke("gemini:openKeyPage"),
    openInstallGuide: () => ipcRenderer.invoke("gemini:openInstallGuide"),
  },
};
contextBridge.exposeInMainWorld("loom", bridge);
