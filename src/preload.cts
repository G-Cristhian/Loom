import { contextBridge, ipcRenderer } from "electron";
import type { LoomBridge } from "./bridge.js";

// Sandboxed preloads can require Electron only. All other imports must be types.
const bridge: LoomBridge = {
  agents: {
    list: () => ipcRenderer.invoke("agents:list"),
    save: (agent, apiKey) => ipcRenderer.invoke("agents:save", agent, apiKey),
    delete: (id) => ipcRenderer.invoke("agents:delete", id),
  },
  projects: {
    list: () => ipcRenderer.invoke("projects:list"),
    create: (input) => ipcRenderer.invoke("projects:create", input),
    update: (id, input) => ipcRenderer.invoke("projects:update", id, input),
    setAgents: (id, agentIds) => ipcRenderer.invoke("projects:setAgents", id, agentIds),
    delete: (id) => ipcRenderer.invoke("projects:delete", id),
  },
  teams: {
    list: () => ipcRenderer.invoke("teams:list"),
    create: (input) => ipcRenderer.invoke("teams:create", input),
    update: (id, input) => ipcRenderer.invoke("teams:update", id, input),
    delete: (id) => ipcRenderer.invoke("teams:delete", id),
  },
  claude: {
    status: () => ipcRenderer.invoke("claude:status"),
    login: () => ipcRenderer.invoke("claude:login"),
    cancelLogin: () => ipcRenderer.invoke("claude:cancelLogin"),
    saveToken: (token) => ipcRenderer.invoke("claude:saveToken", token),
    removeToken: () => ipcRenderer.invoke("claude:removeToken"),
    openInstallGuide: () => ipcRenderer.invoke("claude:openInstallGuide"),
  },
  codex: {
    status: () => ipcRenderer.invoke("codex:status"),
    login: () => ipcRenderer.invoke("codex:login"),
    cancelLogin: () => ipcRenderer.invoke("codex:cancelLogin"),
    logout: () => ipcRenderer.invoke("codex:logout"),
    openInstallGuide: () => ipcRenderer.invoke("codex:openInstallGuide"),
  },
};
contextBridge.exposeInMainWorld("loom", bridge);
