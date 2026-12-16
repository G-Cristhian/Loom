import fs from "node:fs/promises";
import { join, sep } from "node:path";
import { homedir } from "node:os";
import type { Agent, SavedAgent } from "./agents/agent.js";
import { backendFor } from "./agents/agent-data.js";
import { agentSlug, record, recoverAgent, validAgentInput, validApiKey } from "./agents/agent-validation.js";
import { validSlugId } from "./text-validation.js";
import { configToHarness, harnessToConfig } from "./agents/harness-config.js";
import { StorageError } from "./storage-result.js";
import { SafeDirectory, TEMP_PREFIX, json, missing } from "./safe-directory.js";
import { KeychainError, type Keychain } from "./keychain.js";
import { object } from "./text-validation.js";
import { validateContextFiles, validContextPath } from "./context-files.js";
import { addRegularContextFiles } from "./context-file-reader.js";

const AGENT_FILES = ["identity.json", "backend.json", "harness.md", "skills.json", "tools.json", "memory/config.json", "agent.json"];
interface AgentFile { content: string; mtimeMs: number }
function newestMtime(files: (Pick<AgentFile, "mtimeMs"> | undefined)[], fallback: string): string {
  const times = files.flatMap((file) => file ? [file.mtimeMs] : []);
  return times.length ? new Date(Math.max(...times)).toISOString() : fallback;
}
const keyReference = (value: unknown) => record(value).apiKey === "keychain";
function parseJson(raw: string | undefined): unknown {
  try { return raw === undefined ? undefined : JSON.parse(raw); }
  catch { return undefined; }
}
function createdAt(identity: unknown): string {
  const value = record(identity).createdAt;
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : new Date(0).toISOString();
}
function contextPaths(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const { contextFiles } = object(JSON.parse(raw));
  return validateContextFiles(contextFiles === undefined ? [] : contextFiles);
}

export class AgentFileStore extends SafeDirectory {
  private readonly agentsDirectory: string;

  constructor(root: string, private readonly keychain: Keychain, private readonly home = homedir()) {
    super(root);
    this.agentsDirectory = join(this.root, "agents");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.agentsDirectory);
  }

  private folder(id: string): string {
    return join(this.agentsDirectory, id);
  }

  private async readFile(path: string): Promise<AgentFile | undefined> {
    try {
      const info = await this.stat(path);
      if (!info?.isFile()) return undefined;
      return { content: await fs.readFile(path, "utf8"), mtimeMs: info.mtimeMs };
    } catch (error) { if (missing(error)) return undefined; throw error; }
  }

  private metadata(agent: Agent, updatedAt: string): SavedAgent {
    const folder = this.folder(agent.id);
    return {
      ...agent, updatedAt,
      folder: folder.startsWith(this.home + sep) ? "~" + folder.slice(this.home.length) : folder,
    };
  }

  private async readAgent(id: string): Promise<SavedAgent | null> {
    const folder = this.folder(id);
    const files = await Promise.all(AGENT_FILES.map((name) => name === "agent.json" ? this.contextFile(id) : this.readFile(join(folder, name))));
    const [identityRaw, backendRaw, config, skills, tools, memory, metadata] = files.map((file) => file?.content);
    const contextFiles = contextPaths(metadata);
    const identity = parseJson(identityRaw);
    const backend = parseJson(backendRaw);
    const harness = config === undefined ? undefined : configToHarness(config);
    const agent = recoverAgent({
      id, identity, backend, skills: parseJson(skills), tools: parseJson(tools), memory: parseJson(memory),
      harness: harness?.ok ? harness.harness : undefined,
      createdAt: createdAt(identity), hasApiKey: keyReference(backend), contextFiles,
    });
    if (!agent) return null;
    let updatedAt = agent.createdAt;
    try { updatedAt = newestMtime(files, agent.createdAt); }
    catch { /* Display metadata must not hide an otherwise readable agent. */ }
    return this.metadata(agent, updatedAt);
  }

  list(): Promise<SavedAgent[]> {
    return this.queued(async () => {
      const info = await this.stat(this.agentsDirectory);
      if (!info) return [];
      if (!info.isDirectory()) throw new StorageError("storage");
      const entries = await fs.readdir(this.agentsDirectory, { withFileTypes: true });
      const agents = await Promise.all(entries.filter((entry) => entry.isDirectory() && validSlugId(entry.name))
        .map(async (entry) => {
          try { return await this.readAgent(entry.name); }
          catch { return null; }
        }));
      return agents.filter((agent): agent is SavedAgent => agent !== null)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
    });
  }

  async has(id: unknown): Promise<boolean> {
    if (!validSlugId(id)) return false;
    try {
      return (await this.readAgent(id)) !== null;
    } catch { return false; }
  }

  private files(agent: Agent): Record<string, string> {
    return {
      "agent.json": json({ contextFiles: agent.contextFiles }),
      "identity.json": json({ ...agent.identity, createdAt: agent.createdAt }),
      "harness.md": harnessToConfig(agent.harness),
      "skills.json": json(agent.skills),
      "tools.json": json(agent.tools),
      "memory/config.json": json(agent.memory),
      // Publish a new key reference only after all other files have been written.
      "backend.json": json({ ...agent.backend, apiKey: agent.hasApiKey ? "keychain" : null }),
    };
  }

  async save(rawInput: unknown, apiKey?: unknown): Promise<SavedAgent> {
    // Context paths are owned by the main-process picker, including on updates.
    const { contextFiles: _ignored, ...input } = object(rawInput);
    if (!validAgentInput(input) || !validApiKey(apiKey)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.stat(this.agentsDirectory))?.isDirectory()) throw new StorageError("storage");
      const updating = "id" in input;
      let id: string;
      const current: Record<string, string | undefined> = {};
      if (updating) {
        id = input.id;
        const folder = this.folder(id);
        const info = await this.stat(folder);
        if (!info) throw new StorageError("invalid");
        if (!info.isDirectory()) throw new StorageError("storage");
        [current["identity.json"], current["backend.json"], current["agent.json"]] = await Promise.all([
          this.readFile(join(folder, "identity.json")), this.readFile(join(folder, "backend.json")), this.contextFile(id),
        ]).then((files) => files.map((file) => file?.content));
        const name = record(parseJson(current["identity.json"])).name;
        if (typeof name !== "string" || !name.trim()) throw new StorageError("invalid");
      } else {
        const slug = agentSlug(input.identity.name);
        id = slug;
        for (let suffix = 2; await this.stat(this.folder(id)); suffix++) id = `${slug}-${suffix}`;
      }
      const hadKey = keyReference(parseJson(current["backend.json"]));
      const agent: Agent = {
        ...input, id, createdAt: updating ? createdAt(parseJson(current["identity.json"])) : new Date().toISOString(),
        backend: backendFor(input.backend.id, input.backend.model),
        hasApiKey: !!apiKey || hadKey,
        contextFiles: contextPaths(current["agent.json"]),
      };
      let previousKey: string | undefined;
      let keyWritten = false;
      let temporary: string | undefined;
      let written = false;
      try {
        if (apiKey) {
          if (hadKey) previousKey = await this.keychain.get(id);
          await this.keychain.set(id, apiKey);
          keyWritten = true;
        }
        const folder = this.folder(id);
        if (!updating) temporary = await fs.mkdtemp(join(this.agentsDirectory, TEMP_PREFIX));
        const destination = temporary ?? folder;
        const memory = join(destination, "memory");
        await this.ensureDirectory(memory);
        written = await this.replaceFiles(this.agentsDirectory, destination, this.files(agent), current);
        if (temporary) {
          await this.stat(temporary);
          await this.stat(folder);
          await fs.rename(temporary, folder);
          temporary = undefined;
        }
      } catch (error) {
        if (keyWritten) {
          try {
            if (previousKey !== undefined) await this.keychain.set(id, previousKey);
            else await this.keychain.delete(id);
          } catch { /* Cleanup is best effort; never propagate keychain tool output. */ }
        }
        if (error instanceof KeychainError) throw new StorageError("keychain");
        throw error;
      } finally {
        if (temporary) await this.remove(temporary);
      }
      // The commit succeeded. Display metadata must never roll back its key or fail the save.
      let updatedAt: string;
      try {
        updatedAt = written ? new Date().toISOString() : newestMtime(
          await Promise.all(AGENT_FILES.map((name) => this.stat(join(this.folder(id), name)))), agent.createdAt,
        );
      } catch { updatedAt = new Date().toISOString(); }
      return this.metadata(agent, updatedAt);
    });
  }

  private async contextFile(id: string): Promise<AgentFile | undefined> {
    const path = join(this.folder(id), "agent.json");
    const info = await this.stat(path);
    if (!info) return undefined;
    if (!info.isFile()) throw new StorageError("invalid");
    return { content: await fs.readFile(path, "utf8"), mtimeMs: info.mtimeMs };
  }

  private changeContextFiles(id: unknown, change: (paths: string[]) => Promise<string[]>): Promise<SavedAgent> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const saved = await this.readAgent(id);
      if (!saved) throw new StorageError("invalid");
      const contextFiles = await change(saved.contextFiles);
      if (JSON.stringify(contextFiles) === JSON.stringify(saved.contextFiles)) return saved;
      const written = await this.replaceFiles(this.agentsDirectory, this.folder(id), { "agent.json": json({ contextFiles }) });
      return { ...saved, contextFiles, updatedAt: written ? new Date().toISOString() : saved.updatedAt };
    });
  }

  addContextFiles(id: unknown, selected: string[]): Promise<SavedAgent> {
    return this.changeContextFiles(id, (paths) => addRegularContextFiles(paths, selected));
  }

  removeContextFile(id: unknown, path: unknown): Promise<SavedAgent> {
    if (!validContextPath(path)) throw new StorageError("invalid");
    return this.changeContextFiles(id, async (paths) => paths.filter((item) => item !== path));
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = this.folder(id);
      const hadKey = keyReference(parseJson((await this.readFile(join(folder, "backend.json")))?.content));
      await this.removeFolder(this.agentsDirectory, id, async () => {
        if (hadKey) {
          try { await this.keychain.delete(id); } catch { /* The agent is already hidden. */ }
        }
      });
    });
  }
}
