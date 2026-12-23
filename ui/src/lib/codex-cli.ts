import { request } from "./bridge-request";

export const codexCli = {
  models: () => request(() => window.loom.codex.models()),
  status: () => request(() => window.loom.codex.status()),
  login: () => request(() => window.loom.codex.login()),
  cancelLogin: () => request(() => window.loom.codex.cancelLogin()),
  logout: () => request(() => window.loom.codex.logout()),
  openInstallGuide: () => request(() => window.loom.codex.openInstallGuide()),
};
