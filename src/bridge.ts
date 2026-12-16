import type { SettingsBridge } from "./settings/bridge.js";
import type { SessionBridge } from "./sessions/bridge.js";
import type { AgentBridge } from "./agents/bridge.js";
import type { ProjectBridge } from "./projects/bridge.js";
import type { TeamBridge } from "./teams/bridge.js";
import type { ClaudeBridge } from "./claude-bridge.js";
import type { CodexBridge } from "./codex-bridge.js";

export interface LoomBridge { settings: SettingsBridge; sessions: SessionBridge; agents: AgentBridge; projects: ProjectBridge; teams: TeamBridge; claude: ClaudeBridge; codex: CodexBridge }
