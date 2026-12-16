import type { TemplateBridge } from "./templates/bridge.js";
import type { ProfileBridge } from "./profile/bridge.js";
import type { SettingsBridge } from "./settings/bridge.js";
import type { SessionBridge } from "./sessions/bridge.js";
import type { AgentBridge } from "./agents/bridge.js";
import type { ProjectBridge } from "./projects/bridge.js";
import type { TeamBridge } from "./teams/bridge.js";
import type { ClaudeBridge } from "./claude-bridge.js";
import type { CodexBridge } from "./codex-bridge.js";
import type { ContextFilesBridge } from "./context-files.js";
import type { EditorBridge } from "./projects/editor.js";
import type { StorageResult } from "./storage-result.js";

export interface GeminiStatus { keychainAvailable: boolean; connected: boolean }

export interface GeminiBridge {
  status(): Promise<StorageResult<GeminiStatus>>;
  save(value: string): Promise<StorageResult<void>>;
  remove(): Promise<StorageResult<void>>;
  openKeyPage(): Promise<StorageResult<void>>;
}

export interface LoomBridge { editor: EditorBridge; profile: ProfileBridge; templates: TemplateBridge; contextFiles: ContextFilesBridge; settings: SettingsBridge; sessions: SessionBridge; agents: AgentBridge; projects: ProjectBridge; teams: TeamBridge; claude: ClaudeBridge; codex: CodexBridge; gemini: GeminiBridge }
