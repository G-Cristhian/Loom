import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { S } from "./strings.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";
import { record, recoverAgent } from "./agents/agent-validation.js";
import { agentDraft } from "./agents/agent.js";
import { validateContextFiles } from "./context-files.js";
import { normalizeKnowledgeBase } from "./knowledge-base-files.js";
import {
  versionChanges,
  versionEqual,
  stateFromVersion,
  versionSummary,
  type AgentVersion,
  type VersionDetail,
  type VersionList,
  type VersionReason,
  type VersionState,
} from "./agents/agent-versions.js";

const VERSION_LIMIT = 50;
export function validVersionFile(file: unknown): file is string {
  return (
    typeof file === "string" &&
    file.length === 34 &&
    /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{4}\.json$/.test(file)
  );
}
function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
function parseVersion(raw: unknown, file: string): AgentVersion {
  const value = record(raw);
  const keys = [
    "version",
    "savedAt",
    "reason",
    "agent",
    "contextFiles",
    ...(Object.hasOwn(value, "knowledgeBase") ? ["knowledgeBase"] : []),
    ...(value.reason === "restore" ? ["restoredFrom"] : []),
  ];
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    value.version !== 1 ||
    !validDate(value.savedAt) ||
    !["save", "restore", "import", "before"].includes(value.reason as string) ||
    (value.reason === "restore" && !validDate(value.restoredFrom)) ||
    !file.startsWith(value.savedAt.replaceAll(":", "-") + "-") ||
    Object.hasOwn(record(value.agent), "id") ||
    !Array.isArray(value.contextFiles)
  )
    throw new StorageError("invalid");
  validateContextFiles(value.contextFiles);
  const recovered = recoverAgent({ ...record(value.agent), id: "agent" });
  if (!recovered) throw new StorageError("invalid");
  const { knowledgeBase: rawKnowledgeBase, ...rest } = value;
  const knowledgeBase = normalizeKnowledgeBase(rawKnowledgeBase);
  return {
    ...rest,
    agent: agentDraft(recovered),
    ...(knowledgeBase ? { knowledgeBase } : {}),
  } as unknown as AgentVersion;
}

type StoredVersion = { file: string; version: AgentVersion };
export class AgentVersionFiles extends SafeDirectory {
  private async directory(id: unknown): Promise<string> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const agent = join(this.root, "agents", id);
    if (!(await this.stat(agent))?.isDirectory()) throw new StorageError("invalid");
    return join(agent, "versions");
  }

  private async read(
    id: unknown,
    latestOnly = false,
  ): Promise<{ versions: StoredVersion[]; skipped: number; firstKnown: boolean }> {
    const directory = await this.directory(id);
    const info = await this.stat(directory);
    if (!info) return { versions: [], skipped: 0, firstKnown: true };
    if (!info.isDirectory()) throw new StorageError("storage");
    const files = (await fs.readdir(directory)).filter(validVersionFile);
    const versions: StoredVersion[] = [];
    let skipped = 0;
    const ordered = files.sort();
    for (const file of latestOnly ? ordered.reverse() : ordered) {
      try {
        const version = await this.readJson(join(directory, file), (raw) =>
          parseVersion(raw, file),
        );
        versions.push({ file, version });
        if (latestOnly) break;
      } catch {
        skipped++;
      }
    }
    return { versions, skipped, firstKnown: files.length < VERSION_LIMIT && skipped === 0 };
  }

  async list(id: unknown): Promise<VersionList> {
    const { versions, skipped, firstKnown } = await this.read(id);
    return {
      skipped,
      versions: versions
        .map(({ file, version }, index) => ({
          file,
          savedAt: version.savedAt,
          reason: version.reason,
          ...(version.restoredFrom && (index > 0 || firstKnown)
            ? { restoredFrom: version.restoredFrom }
            : {}),
          summary:
            index === 0 && !firstKnown && version.reason !== "before"
              ? S.agents.versions.oldestKept
              : versionSummary(
                  index ? versionChanges(versions[index - 1].version, version, false) : [],
                  version,
                  index === 0,
                ),
        }))
        .reverse(),
    };
  }

  async detail(id: unknown, file: unknown): Promise<VersionDetail> {
    if (!validVersionFile(file)) throw new StorageError("invalid");
    const { versions, firstKnown } = await this.read(id);
    const index = versions.findIndex((entry) => entry.file === file);
    if (index < 0) throw new StorageError("invalid");
    return {
      ...versions[index],
      comparison: index
        ? "previous"
        : firstKnown || versions[index].version.reason === "before"
          ? "first"
          : "unavailable",
      changes: index ? versionChanges(versions[index - 1].version, versions[index].version) : [],
    };
  }

  async append(
    id: string,
    state: VersionState,
    reason: VersionReason,
    restoredFrom?: string,
  ): Promise<void> {
    const directory = await this.directory(id);
    await this.ensureDirectory(directory);
    const files = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => validVersionFile(entry.name) && (entry.isFile() || entry.isSymbolicLink()))
      .map((entry) => entry.name)
      .sort();
    const lastTime = files
      .at(-1)
      ?.slice(0, 24)
      .replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3");
    const savedAt = new Date(
      Math.max(Date.now(), (Date.parse(lastTime ?? "") || 0) + 1),
    ).toISOString();
    let file: string;
    do {
      file = `${savedAt.replaceAll(":", "-")}-${randomBytes(2).toString("hex")}.json`;
    } while (await this.stat(join(directory, file)));
    const version: AgentVersion = {
      version: 1,
      savedAt,
      reason,
      ...(restoredFrom ? { restoredFrom } : {}),
      ...state,
    };
    await this.replaceFiles(directory, directory, { [file]: json(version) }, { [file]: undefined });
    for (const oldest of [...files, file]
      .sort()
      .slice(0, Math.max(0, files.length + 1 - VERSION_LIMIT))) {
      await fs.unlink(join(directory, oldest));
    }
  }

  async recordSave(
    id: string,
    previous: VersionState | undefined,
    next: VersionState,
    reason: VersionReason,
    restoredFrom?: string,
  ): Promise<void> {
    if (previous && versionEqual(previous, next)) return;
    const { versions } = await this.read(id, true);
    if (previous && !versions.length) await this.append(id, previous, "before");
    await this.append(id, next, reason, restoredFrom);
  }

  async preserveCurrent(id: string, current: VersionState): Promise<void> {
    const { versions } = await this.read(id, true);
    const latest = versions.at(-1)?.version;
    if (!latest || !versionEqual(stateFromVersion(latest), current)) {
      await this.append(id, current, latest ? "save" : "before");
    }
  }
}
