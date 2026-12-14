import { request } from "./bridge-request";

export const claudeCli = {
  status: () => request(() => window.loom.claude.status()),
  login: () => request(() => window.loom.claude.login()),
  cancelLogin: () => request(() => window.loom.claude.cancelLogin()),
  saveToken: (token: string) => request(() => window.loom.claude.saveToken(token)),
  removeToken: () => request(() => window.loom.claude.removeToken()),
  openInstallGuide: () => request(() => window.loom.claude.openInstallGuide()),
};
