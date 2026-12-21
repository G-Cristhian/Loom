import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, TEMP_PREFIX, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";
import { record, validAgentInput } from "./agents/agent-validation.js";
import { validateContextFiles } from "./context-files.js";
import { versionChanges, versionEqual, versionSummary, type AgentVersion, type VersionDetail, type VersionList, type VersionReason, type VersionState } from "./agents/agent-versions.js";

export const VERSION_LIMIT = 50;
export function validVersionFile(file: unknown): file is string {
  return typeof file === "string" && file.length === 34 && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{4}\.json$/.test(file);
}
function validDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function parseVersion(raw: unknown, file: string): AgentVersion {
  const value = record(raw);
  const keys = ["version", "savedAt", "reason", "agent", "contextFiles", ...(value.reason === "restore" ? ["restoredFrom"] : [])];
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))
    || value.version !== 1 || !validDate(value.savedAt) || !["save", "restore", "import", "before"].includes(value.reason as string)
    || (value.reason === "restore" && !validDate(value.restoredFrom))
    || !file.startsWith(value.savedAt.replaceAll(":", "-") + "-")
    || !validAgentInput(value.agent) || Object.hasOwn(value.agent, "id") || !Array.isArray(value.contextFiles)) throw new StorageError("invalid");
  validateContextFiles(value.contextFiles);
  return value as unknown as AgentVersion;
}

type StoredVersion = { file: string; version: AgentVersion };
/** Called only within AgentFileStore's queue, including the settings commit. */
export class AgentVersionFiles extends SafeDirectory {
  private async directory(id: unknown): Promise<string> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const agent = join(this.root, "agents", id);
    if (!(await this.stat(agent))?.isDirectory()) throw new StorageError("invalid");
    return join(agent, "versions");
  }

  private async read(id: unknown, latestOnly = false): Promise<{ versions: StoredVersion[]; skipped: number }> {
    const directory = await this.directory(id);
    const info = await this.stat(directory);
    if (!info) return { versions: [], skipped: 0 };
    if (!info.isDirectory()) throw new StorageError("storage");
    const files = (await fs.readdir(directory)).filter((file) => !file.startsWith(TEMP_PREFIX));
    const versions: StoredVersion[] = [];
    let skipped = 0;
    const ordered = files.sort();
    for (const file of latestOnly ? ordered.reverse() : ordered) {
      try {
        if (!validVersionFile(file)) throw new StorageError("invalid");
        const version = await this.readJson(join(directory, file), (raw) => parseVersion(raw, file));
        versions.push({ file, version });
        if (latestOnly) break;
      } catch { skipped++; }
    }
    return { versions, skipped };
  }

  async list(id: unknown): Promise<VersionList> {
    const { versions, skipped } = await this.read(id);
    return { skipped, versions: versions.map(({ file, version }, index) => ({ file, savedAt: version.savedAt, reason: version.reason,
      summary: versionSummary(index ? versionChanges(versions[index - 1].version, version, false) : [], version, index === 0),
    })).reverse() };
  }

  async detail(id: unknown, file: unknown): Promise<VersionDetail> {
    if (!validSlugId(id) || !validVersionFile(file)) throw new StorageError("invalid");
    const { versions } = await this.read(id);
    const index = versions.findIndex((entry) => entry.file === file);
    if (index < 0) throw new StorageError("invalid");
    return { ...versions[index], changes: index ? versionChanges(versions[index - 1].version, versions[index].version) : [] };
  }

  async append(id: string, state: VersionState, reason: VersionReason, restoredFrom?: string): Promise<void> {
    const directory = await this.directory(id);
    await this.ensureDirectory(directory);
    const files = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => validVersionFile(entry.name) && (entry.isFile() || entry.isSymbolicLink()))
      .map((entry) => entry.name).sort();
    // Monotonic milliseconds keep queued saves ordered even with a fixed or backwards clock.
    const lastTime = files.at(-1)?.slice(0, 24).replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3");
    const savedAt = new Date(Math.max(Date.now(), (Date.parse(lastTime ?? "") || 0) + 1)).toISOString();
    let file: string;
    do { file = `${savedAt.replaceAll(":", "-")}-${randomBytes(2).toString("hex")}.json`; }
    while (await this.stat(join(directory, file)));
    const version: AgentVersion = { version: 1, savedAt, reason, ...(restoredFrom ? { restoredFrom } : {}), ...state };
    await this.replaceFiles(directory, directory, { [file]: json(version) }, { [file]: undefined });
    for (const oldest of [...files, file].sort().slice(0, Math.max(0, files.length + 1 - VERSION_LIMIT))) {
      // Unlink only a version file. Never recursively remove a directory supplied in its place.
      await fs.unlink(join(directory, oldest));
    }
  }

  async recordSave(id: string, previous: VersionState | undefined, next: VersionState, reason: VersionReason, restoredFrom?: string): Promise<void> {
    if (previous && versionEqual(previous, next)) return;
    // Saves only need to know whether a readable baseline already exists.
    const { versions } = await this.read(id, true);
    if (previous && !versions.length) await this.append(id, previous, "before");
    await this.append(id, next, reason, restoredFrom);
  }

  async preserveCurrent(id: string, current: VersionState): Promise<void> {
    const { versions } = await this.read(id, true);
    const latest = versions.at(-1)?.version;
    if (!latest || !versionEqual({ agent: latest.agent, contextFiles: latest.contextFiles }, current)) {
      await this.append(id, current, latest ? "save" : "before");
    }
  }
}
