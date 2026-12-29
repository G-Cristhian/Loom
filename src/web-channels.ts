import { record } from "./record.js";

function sanitizeSettings(value: unknown): unknown {
  const v = record(value); if (!v) return value;
  const { browserAccess: _browserAccess, claudePath: _claudePath, codexPath: _codexPath, geminiPath: _geminiPath, ...safe } = v;
  return safe;
}
import { SECRET_MASK, maskUrlQuery } from "./secret-mask.js";
// Local file paths remain visible to the signed-in browser by owner decision.
// Versions include serialized custom tools in their change descriptions as well as the snapshot.
export function sanitizeAgentResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeAgentResponse);
  const obj = record(value); if (!obj) return value;
  if (typeof obj.field === "string" && obj.field.startsWith("custom.")) {
    const clean = (v: unknown) => { if (typeof v !== "string" || !v) return v; try { return JSON.stringify(sanitizeAgentResponse(JSON.parse(v)), null, 2); } catch { return ""; } };
    const { diff: _diff, ...rest } = obj;
    return { ...rest, before: clean(obj.before), after: clean(obj.after) };
  }
  return Object.fromEntries(Object.entries(obj).map(([key, item]) => [key,
    key === "url" && obj.type === "http" && typeof item === "string" ? maskUrlQuery(item)
      : key === "headers" && obj.type === "http" && Array.isArray(item)
      ? item.map((header) => { const h = record(header); return h ? { ...h, value: SECRET_MASK } : header; })
      : sanitizeAgentResponse(item)]));
}
export function sanitizeScheduleResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeScheduleResponse);
  const obj = record(value); if (!obj) return value;
  return Object.fromEntries(Object.entries(obj).map(([key, item]) => [key,
    key === "webhook" && record(item) ? { ...sanitizeScheduleResponse(item) as Record<string, unknown>, url: "https://masked.invalid/", ...(Object.hasOwn(record(item)!, "secret") ? { secret: SECRET_MASK } : {}) } : sanitizeScheduleResponse(item)]));
}

const common = (value: unknown) => sanitizeScheduleResponse(sanitizeAgentResponse(value));
const settings = (value: unknown) => sanitizeSettings(common(value));
const info = (value: unknown) => { const v = record(common(value)); return v ? { version: v.version, platform: v.platform, dataFolder: "", cli: { claude: {}, codex: {}, gemini: {} } } : {}; };
const status = (fields: string[]) => (value: unknown) => { const v = record(common(value)) ?? {}; return Object.fromEntries(fields.filter((field) => Object.hasOwn(v, field)).map((field) => [field, v[field]])); };
const claudeStatus = status(["installed", "signedIn", "tokenSaved"]);
const codexStatus = status(["installed", "signedIn", "method"]);
const geminiStatus = status(["keychainAvailable", "connected"]);

type ChannelPolicy = { sanitize: (value: unknown) => unknown; browserAction?: true };
export const WEB_CHANNELS: Readonly<Record<string, ChannelPolicy>> = {
  "agentTests:list": { sanitize: common },
  "agentTests:save": { sanitize: common },
  "agentTests:history": { sanitize: common },
  "agentTests:run": { sanitize: common },
  "agentTests:status": { sanitize: common },
  "agentTests:cancel": { sanitize: common },
  "guardrails:validateRegex": { sanitize: common },
  "guardrails:saveAgentRules": { sanitize: common },
  "guardrails:listHeld": { sanitize: common },
  "guardrails:approve": { sanitize: common },
  "guardrails:discard": { sanitize: common },
  "agents:versions": { sanitize: common },
  "agents:version": { sanitize: common },
  "agents:list": { sanitize: common },
  "agents:save": { sanitize: common, browserAction: true },
  "agents:delete": { sanitize: common },
  "agents:readMemory": { sanitize: common },
  "agents:saveMemory": { sanitize: common },
  "agents:removeContextFile": { sanitize: common },
  "agents:removeKnowledgeBase": { sanitize: common },
  "agents:knowledgeBaseFiles": { sanitize: common },
  "agents:knowledgeBaseStatus": { sanitize: common },
  "agents:checkKnowledgeBase": { sanitize: common },
  "agents:reindexKnowledgeBase": { sanitize: common },
  "projects:list": { sanitize: common },
  "projects:create": { sanitize: common, browserAction: true },
  "projects:update": { sanitize: common, browserAction: true },
  "projects:setAgents": { sanitize: common },
  "projects:delete": { sanitize: common },
  "projects:removeContextFile": { sanitize: common },
  "editor:list": { sanitize: common },
  "editor:read": { sanitize: common },
  "editor:write": { sanitize: common },
  "contextFiles:status": { sanitize: common },
  "templates:list": { sanitize: common },
  "templates:save": { sanitize: common },
  "templates:delete": { sanitize: common },
  "workflows:list": { sanitize: common },
  "workflows:create": { sanitize: common },
  "workflows:update": { sanitize: common },
  "workflows:delete": { sanitize: common },
  "workflows:run": { sanitize: common },
  "workflows:continue": { sanitize: common },
  "workflows:stop": { sanitize: common },
  "workflows:listRuns": { sanitize: common },
  "schedules:notificationsSupported": { sanitize: common },
  "schedules:keychainAvailable": { sanitize: common },
  "schedules:list": { sanitize: common },
  "schedules:create": { sanitize: common, browserAction: true },
  "schedules:update": { sanitize: common, browserAction: true },
  "schedules:setEnabled": { sanitize: common },
  "schedules:delete": { sanitize: common },
  "schedules:listRuns": { sanitize: common },
  "schedules:runNow": { sanitize: common },
  "schedules:skipNext": { sanitize: common },
  "schedules:status": { sanitize: common },
  "teams:start": { sanitize: common },
  "teams:list": { sanitize: common },
  "teams:create": { sanitize: common },
  "teams:update": { sanitize: common },
  "teams:delete": { sanitize: common },
  "profile:get": { sanitize: common },
  "profile:save": { sanitize: common },
  "profile:storage": { sanitize: common },
  "settings:get": { sanitize: settings },
  "settings:setGuardrails": { sanitize: settings },
  "settings:setTheme": { sanitize: settings },
  "settings:info": { sanitize: info },
  "sessions:clear": { sanitize: common },
  "sessions:list": { sanitize: common },
  "sessions:search": { sanitize: common },
  "sessions:get": { sanitize: common },
  "sessions:trace": { sanitize: common },
  "sessions:attachment": { sanitize: common },
  "sessions:updateMemory": { sanitize: common },
  "sessions:send": { sanitize: common },
  "sessions:stop": { sanitize: common },
  "sessions:test": { sanitize: common },
  "sessions:stopTest": { sanitize: common },
  "sessions:setTags": { sanitize: common },
  "claude:folderLock": { sanitize: common },
  "claude:status": { sanitize: claudeStatus },
  "codex:models": { sanitize: common },
  "codex:status": { sanitize: codexStatus },
  "gemini:status": { sanitize: geminiStatus },
};

export const DESKTOP_ONLY = [
  "agents:addContextFiles",
  "agents:chooseKnowledgeBase",
  "agents:export",
  "agents:import",
  "agents:pickImport",
  "agents:previewImport",
  "agents:restore",
  "browserAccess:createLink",
  "browserAccess:get",
  "browserAccess:newPasscode",
  "browserAccess:revealPasscode",
  "browserAccess:set",
  "claude:cancelLogin",
  "claude:login",
  "claude:openInstallGuide",
  "claude:removeToken",
  "claude:saveToken",
  "codex:cancelLogin",
  "codex:login",
  "codex:logout",
  "codex:openInstallGuide",
  "gemini:openInstallGuide",
  "gemini:openKeyPage",
  "gemini:remove",
  "gemini:save",
  "links:open",
  "profile:export",
  "projects:addContextFiles",
  "schedules:chooseFolder",
  "sessions:export",
  "settings:chooseCliPath",
  "settings:openDataFolder",
  "settings:openReleases",
  "settings:resetCliPath",
  "share:start",
  "share:status",
  "share:stop",
] as const;
