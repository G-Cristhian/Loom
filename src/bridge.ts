import type { AgentTestsBridge } from "./agent-tests/bridge.js";
import type { GuardrailsBridge } from "./guardrails/bridge.js";
import type { WorkflowBridge } from "./workflows/bridge.js";
import type { TemplateBridge } from "./templates/bridge.js";
import type { ProfileBridge } from "./profile/bridge.js";
import type { SettingsBridge } from "./settings/bridge.js";
import type { SessionBridge, SessionShareBridge } from "./sessions/bridge.js";
import type { AgentBridge } from "./agents/bridge.js";
import type { ProjectBridge } from "./projects/bridge.js";
import type { ScheduleBridge } from "./schedules/bridge.js";
import type { TeamBridge } from "./teams/bridge.js";
import type { ClaudeBridge } from "./claude-bridge.js";
import type { CodexBridge } from "./codex-bridge.js";
import type { ContextFilesBridge } from "./context-files.js";
import type { EditorBridge } from "./projects/editor.js";
import type { GeminiBridge } from "./gemini-bridge.js";
import type { LinksBridge } from "./links-bridge.js";

export interface BrowserAccessStatus {
  enabled: boolean;
  network: "local" | "lan";
  port: number;
  urls: string[];
  error?: string;
}
export interface BrowserAccessBridge {
  get(): Promise<import("./storage-result.js").StorageResult<BrowserAccessStatus>>;
  set(value: {
    enabled?: boolean;
    network?: "local" | "lan";
  }): Promise<import("./storage-result.js").StorageResult<BrowserAccessStatus>>;
  createLink(): Promise<
    import("./storage-result.js").StorageResult<{ link: string; expiresAt: number }>
  >;
  revealPasscode(): Promise<import("./storage-result.js").StorageResult<string | null>>;
  newPasscode(): Promise<import("./storage-result.js").StorageResult<BrowserAccessStatus>>;
  onChanged(callback: (status: BrowserAccessStatus) => void): () => void;
}
export interface LoomBridge {
  isWebBrowser?: boolean;
  browserAccess: BrowserAccessBridge;
  agentTests: AgentTestsBridge;
  guardrails: GuardrailsBridge;
  share: SessionShareBridge;
  links: LinksBridge;
  workflows: WorkflowBridge;
  schedules: ScheduleBridge;
  editor: EditorBridge;
  profile: ProfileBridge;
  templates: TemplateBridge;
  contextFiles: ContextFilesBridge;
  settings: SettingsBridge;
  sessions: SessionBridge;
  agents: AgentBridge;
  projects: ProjectBridge;
  teams: TeamBridge;
  claude: ClaudeBridge;
  codex: CodexBridge;
  gemini: GeminiBridge;
}
