import type { IpcMain, WebContents, shell } from "electron";
import type { FilePicker } from "./file-picker.js";
import type { SettingsFileStore } from "./settings-files.js";
import type { CliBackend, CliPathInfo, SettingsInfo } from "./settings/settings.js";
import { validExecutable } from "./command-path.js";
import { StorageError } from "./storage-result.js";
import { storageHandler } from "./storage-ipc.js";

export const RELEASES_URL = "https://github.com/G-Cristhian/LoomAI-Agent_Orchestration/releases";

function cliBackend(value: unknown): CliBackend {
  if (value !== "claude" && value !== "codex" && value !== "gemini")
    throw new StorageError("invalid");
  return value;
}

export function registerSettingsHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  options: FilePicker & {
    settings: SettingsFileStore;
    root: string;
    version: string;
    platform: string;
    claude: { detected(): string | undefined };
    codex: { detected(): string | undefined };
    gemini: { detected(): string | undefined };
    shell: Pick<typeof shell, "openPath" | "openExternal">;
  },
): void {
  const { settings } = options;
  const handle = storageHandler(ipcMain, contents);
  handle("settings:get", 0, () => settings.get());
  handle("settings:setGuardrails", 1, (rules) => settings.setGuardrails(rules));
  handle("settings:setTheme", 1, (theme) => settings.setTheme(theme));
  handle("settings:chooseCliPath", 1, async (input) => {
    const backend = cliBackend(input);
    if (settings.loadFailed) throw new StorageError("storage");
    const result = await options.dialog.showOpenDialog(options.window, {
      properties: ["openFile"],
    });
    if (result.canceled) return settings.get();
    return settings.setCliPath(backend, result.filePaths[0]);
  });
  handle("settings:resetCliPath", 1, (backend) => settings.resetCliPath(cliBackend(backend)));
  function cliInfo(backend: CliBackend): CliPathInfo {
    if (settings.loadFailed) return {};
    const override = settings.current[`${backend}Path`];
    return override === undefined
      ? { detected: options[backend].detected() }
      : { override, overrideValid: validExecutable(override) };
  }
  handle("settings:info", 0, async (): Promise<SettingsInfo> => ({
    version: options.version,
    dataFolder: options.root,
    platform: options.platform,
    cli: { claude: cliInfo("claude"), codex: cliInfo("codex"), gemini: cliInfo("gemini") },
  }));
  handle("settings:openDataFolder", 0, async () => {
    if (await options.shell.openPath(options.root)) throw new StorageError("storage");
  });
  handle("settings:openReleases", 0, () => options.shell.openExternal(RELEASES_URL));
}
