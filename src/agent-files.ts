import { prepareAgentSave } from "./browser-agent-guard.js";
import { DEFAULT_KNOWLEDGE_SEARCH } from "./agents/agent.js";
const MAX_TEST_FILE_SIZE = 25 * 1024 * 1024;
import {
  MAX_TEST_RUNS,
  validTestCases,
  type AgentTestCase,
  type TestRun,
} from "./agent-tests/agent-tests.js";
import { guardrailRulesError, validGuardrailRules } from "./guardrails/guardrails.js";
import { parseKnowledgeIndex, type KnowledgeIndex } from "./agents/knowledge-index.js";
import {
  KNOWLEDGE_DIMENSIONS,
  knowledgeVectorMetadata,
  parseKnowledgeVectorMetadata,
  type KnowledgeVectors,
} from "./agents/knowledge-vectors.js";
import { S } from "./strings.js";
import { AgentVersionFiles } from "./agent-version-files.js";
import {
  versionEqual,
  versionState,
  stateFromVersion,
  type VersionDetail,
  type VersionList,
} from "./agents/agent-versions.js";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join, sep } from "node:path";
import { endianness, homedir } from "node:os";
import { agentDraft, type Agent, type AgentInput, type SavedAgent } from "./agents/agent.js";
import { backendFor } from "./agents/agent-data.js";
import {
  agentSlug,
  record,
  recoverAgent,
  validAgentInput,
  validApiKey,
} from "./agents/agent-validation.js";
import { validSlugId } from "./text-validation.js";
import { configToHarness, harnessToConfig } from "./agents/harness-config.js";
import { StorageError } from "./storage-result.js";
import { SafeDirectory, TEMP_PREFIX, json, missing } from "./safe-directory.js";
import { KeychainError, type Keychain } from "./keychain.js";
import { object } from "./text-validation.js";
import { normalizeContextFiles, validateContextFiles } from "./context-files.js";
import { normalizeKnowledgeBase, validKnowledgeBaseFolder } from "./knowledge-base-files.js";
import type { KnowledgeBase } from "./agents/knowledge-base.js";
import { readBounded } from "./bounded-file-reader.js";
import { appendMemoryText, MAX_AGENT_MEMORY, type AgentMemory } from "./agents/agent-memory.js";

const AGENT_FILES = [
  "identity.json",
  "backend.json",
  "harness.md",
  "skills.json",
  "tools.json",
  "memory/config.json",
  "agent.json",
];
interface AgentFile {
  content: string;
  mtimeMs: number;
}
function newestMtime(files: (Pick<AgentFile, "mtimeMs"> | undefined)[], fallback: string): string {
  const times = files.flatMap((file) => (file ? [file.mtimeMs] : []));
  return times.length ? new Date(Math.max(...times)).toISOString() : fallback;
}
const keyReference = (value: unknown) => record(value).apiKey === "keychain";
function parseJson(raw: string | undefined): unknown {
  try {
    return raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}
function createdAt(identity: unknown): string {
  const value = record(identity).createdAt;
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : new Date(0).toISOString();
}
function needsReview(metadata: unknown): boolean {
  return (
    metadata === null ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    record(metadata).imported === true
  );
}
type AgentMetadata = Pick<
  SavedAgent,
  "contextFiles" | "knowledgeBase" | "knowledgeSearch" | "imported" | "guardrails" | "helpers"
>;
function agentMetadata(agent: AgentMetadata): string {
  return json({
    contextFiles: agent.contextFiles,
    ...(agent.knowledgeSearch && agent.knowledgeSearch !== DEFAULT_KNOWLEDGE_SEARCH
      ? { knowledgeSearch: agent.knowledgeSearch }
      : {}),
    ...(agent.helpers === undefined ? {} : { helpers: agent.helpers }),
    ...(agent.guardrails === undefined ? {} : { guardrails: agent.guardrails }),
    ...(agent.knowledgeBase ? { knowledgeBase: agent.knowledgeBase } : {}),
    ...(agent.imported ? { imported: true } : {}),
  });
}

export class AgentFileStore extends SafeDirectory {
  private readonly agentsDirectory: string;
  private readonly history: AgentVersionFiles;
  private readonly knowledgeIndexes = new Map<string, KnowledgeIndex>();
  private readonly knowledgeVectors = new Map<string, KnowledgeVectors>();
  private readonly knowledgeListeners = new Set<(id: string, folder?: string) => void>();

  constructor(
    root: string,
    private readonly keychain: Keychain,
    private readonly home = homedir(),
  ) {
    super(root);
    this.agentsDirectory = join(this.root, "agents");
    this.history = new AgentVersionFiles(this.root);
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.agentsDirectory);
    try {
      const agents = await fs.readdir(this.agentsDirectory, { withFileTypes: true });
      await Promise.allSettled(
        agents
          .filter((entry) => entry.isDirectory() && validSlugId(entry.name))
          .map(async (entry) => {
            for (const name of ["versions", "knowledge"]) {
              const directory = join(this.folder(entry.name), name);
              if ((await this.stat(directory))?.isDirectory()) await this.sweepTemp(directory);
            }
          }),
      );
    } catch {}
  }

  onKnowledgeBaseChanged(listener: (id: string, folder?: string) => void): () => void {
    this.knowledgeListeners.add(listener);
    return () => {
      this.knowledgeListeners.delete(listener);
    };
  }

  private async resetKnowledge(id: string, folder?: string): Promise<void> {
    this.knowledgeIndexes.delete(id);
    this.knowledgeVectors.delete(id);
    for (const listener of this.knowledgeListeners) listener(id, folder);
    await this.remove(join(this.folder(id), "knowledge"));
  }

  readKnowledgeIndex(id: string): Promise<KnowledgeIndex | undefined> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(() => this.readKnowledgeIndexQueued(id));
  }

  private async readKnowledgeIndexQueued(id: string): Promise<KnowledgeIndex | undefined> {
    const cached = this.knowledgeIndexes.get(id);
    if (cached) return cached;
    try {
      const index = await this.readJson(
        join(this.folder(id), "knowledge", "chunks.json"),
        parseKnowledgeIndex,
      );
      if (index) this.knowledgeIndexes.set(id, index);
      return index;
    } catch {
      return undefined;
    }
  }

  writeKnowledgeIndex(id: string, index: KnowledgeIndex, current: () => boolean): Promise<boolean> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if ((await this.readAgent(id))?.knowledgeBase?.folder !== index.folder || !current())
        return false;
      const directory = join(this.folder(id), "knowledge");
      await this.ensureDirectory(directory);
      const written = await this.replaceFiles(
        directory,
        directory,
        { "chunks.json": JSON.stringify(index) },
        { "chunks.json": undefined },
        TEMP_PREFIX,
        current,
      );
      if (written) this.knowledgeIndexes.set(id, index);
      return written;
    });
  }

  knowledgeVectorsReady(id: string, index: KnowledgeIndex): Promise<boolean> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => !!(await this.knowledgeVectorMetadataQueued(id, index)));
  }

  private async knowledgeVectorMetadataQueued(id: string, index: KnowledgeIndex) {
    try {
      const directory = join(this.folder(id), "knowledge");
      const metadata = await this.readJson(join(directory, "vectors.json"), (raw) =>
        parseKnowledgeVectorMetadata(raw, index),
      );
      if (!metadata) return;
      const info = await this.stat(join(directory, "vectors.bin"));
      return info?.isFile() && info.size === metadata.ids.length * KNOWLEDGE_DIMENSIONS * 4
        ? metadata
        : undefined;
    } catch {
      return undefined;
    }
  }

  readKnowledgeVectors(id: string): Promise<KnowledgeVectors | undefined> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      try {
        const directory = join(this.folder(id), "knowledge");
        const index = await this.readKnowledgeIndexQueued(id);
        if (!index || (await this.readAgent(id))?.knowledgeBase?.folder !== index.folder) return;
        const metadata = await this.knowledgeVectorMetadataQueued(id, index);
        if (!metadata) return;
        const cached = this.knowledgeVectors.get(id);
        if (
          cached &&
          cached.ids.length === index.chunks.length &&
          cached.ids.every((chunkId, row) => chunkId === index.chunks[row].id)
        ) {
          this.knowledgeVectors.delete(id);
          const refreshed = { ...cached, chunks: index.chunks };
          this.knowledgeVectors.set(id, refreshed);
          return refreshed;
        }
        this.knowledgeVectors.delete(id);
        let bytes = await fs.readFile(join(directory, "vectors.bin"));
        const length = metadata.ids.length * KNOWLEDGE_DIMENSIONS;
        if (bytes.byteLength !== length * 4) return;
        let vectors: Float32Array;
        if (endianness() === "LE") {
          if (bytes.byteOffset % 4) bytes = Buffer.from(bytes);
          vectors = new Float32Array(bytes.buffer, bytes.byteOffset, length);
        } else {
          vectors = new Float32Array(length);
          for (let i = 0; i < length; i++) vectors[i] = bytes.readFloatLE(i * 4);
        }
        if (!vectors.every(Number.isFinite)) return;
        const decoded = { chunks: index.chunks, vectors, ids: metadata.ids };
        this.knowledgeVectors.set(id, decoded);
        if (this.knowledgeVectors.size > 2)
          this.knowledgeVectors.delete(this.knowledgeVectors.keys().next().value!);
        return decoded;
      } catch {
        return undefined;
      }
    });
  }

  writeKnowledgeVectors(
    id: string,
    index: KnowledgeIndex,
    vectors: Float32Array,
    current: () => boolean,
  ): Promise<boolean> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if ((await this.readAgent(id))?.knowledgeBase?.folder !== index.folder || !current())
        return false;
      const directory = join(this.folder(id), "knowledge");
      const chunks = await this.readKnowledgeIndexQueued(id);
      const metadata = knowledgeVectorMetadata(index);
      if (!chunks || !parseKnowledgeVectorMetadata(metadata, chunks) || !current()) return false;
      if (vectors.length !== index.chunks.length * KNOWLEDGE_DIMENSIONS)
        throw new StorageError("invalid");
      const bytes =
        endianness() === "LE"
          ? Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength)
          : Buffer.alloc(vectors.byteLength);
      if (endianness() !== "LE")
        for (let i = 0; i < vectors.length; i++) bytes.writeFloatLE(vectors[i], i * 4);
      const written = await this.replaceFiles(
        directory,
        directory,
        { "vectors.bin": bytes, "vectors.json": JSON.stringify(metadata) },
        { "vectors.json": undefined },
        TEMP_PREFIX,
        current,
      );
      if (written) this.knowledgeVectors.delete(id);
      return written;
    });
  }

  private folder(id: string): string {
    return join(this.agentsDirectory, id);
  }

  private async readFile(path: string): Promise<AgentFile | undefined> {
    try {
      const info = await this.stat(path);
      if (!info?.isFile()) return undefined;
      return { content: await fs.readFile(path, "utf8"), mtimeMs: info.mtimeMs };
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  private metadata(agent: Agent & AgentMetadata, updatedAt: string): SavedAgent {
    const folder = this.folder(agent.id);
    return {
      ...agent,
      updatedAt,
      folder: folder.startsWith(this.home + sep) ? "~" + folder.slice(this.home.length) : folder,
    };
  }

  private async readAgent(id: string): Promise<SavedAgent | null> {
    const folder = this.folder(id);
    const files = await Promise.all(
      AGENT_FILES.map((name) =>
        name === "agent.json"
          ? this.readFile(join(folder, name)).catch(() => undefined)
          : this.readFile(join(folder, name)),
      ),
    );
    return this.agentFromFiles(id, files);
  }

  private agentFromFiles(id: string, files: (AgentFile | undefined)[]): SavedAgent | null {
    const [identityRaw, backendRaw, config, skills, tools, memory, metadataRaw] = files.map(
      (file) => file?.content,
    );
    const metadata = parseJson(metadataRaw);
    const contextFiles = normalizeContextFiles(record(metadata).contextFiles);
    const knowledgeBase = normalizeKnowledgeBase(record(metadata).knowledgeBase);
    const identity = parseJson(identityRaw);
    const backend = parseJson(backendRaw);
    const harness = config === undefined ? undefined : configToHarness(config);
    const agent = recoverAgent({
      id,
      identity,
      backend,
      skills: parseJson(skills),
      tools: parseJson(tools),
      memory: parseJson(memory),
      harness: harness?.ok ? harness.harness : undefined,
      createdAt: createdAt(identity),
      hasApiKey: keyReference(backend),
      knowledgeSearch: record(metadata).knowledgeSearch,
      imported: needsReview(metadata),
      guardrails: record(metadata).guardrails,
      helpers: record(metadata).helpers,
    });
    if (!agent) return null;
    let updatedAt = agent.createdAt;
    try {
      updatedAt = newestMtime(files, agent.createdAt);
    } catch {}
    return {
      ...this.metadata(
        { ...agent, contextFiles, ...(knowledgeBase ? { knowledgeBase } : {}) },
        updatedAt,
      ),
      ...(agent.backend.id === "codex" &&
      typeof record(backend).model === "string" &&
      record(backend).model !== agent.backend.model
        ? { codexSavedModel: record(backend).model as string }
        : {}),
    };
  }

  claimCodexModelNotice(id: string, model: string): Promise<boolean> {
    return this.queued(async () => {
      const agent = await this.readAgent(id);
      if (
        !agent ||
        agent.backend.id !== "codex" ||
        (agent.codexSavedModel ?? agent.backend.model) !== model ||
        agent.backend.modelNotice === model
      )
        return false;
      const file = await this.readFile(join(this.folder(id), "backend.json"));
      const backend = record(parseJson(file?.content));
      await this.replaceFiles(
        this.agentsDirectory,
        this.folder(id),
        { "backend.json": json({ ...backend, modelNotice: model }) },
        { "backend.json": file?.content },
      );
      return true;
    });
  }

  list(): Promise<SavedAgent[]> {
    return this.queued(async () => {
      const info = await this.stat(this.agentsDirectory);
      if (!info) return [];
      if (!info.isDirectory()) throw new StorageError("storage");
      const entries = await fs.readdir(this.agentsDirectory, { withFileTypes: true });
      const agents = await Promise.all(
        entries
          .filter((entry) => entry.isDirectory() && validSlugId(entry.name))
          .map(async (entry) => {
            try {
              return await this.readAgent(entry.name);
            } catch {
              return null;
            }
          }),
      );
      return agents
        .filter((agent): agent is SavedAgent => agent !== null)
        .sort(
          (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
        );
    });
  }

  get(id: unknown): Promise<SavedAgent | undefined> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.stat(this.folder(id)))) return undefined;
      const agent = await this.readAgent(id);
      if (!agent) throw new StorageError("storage");
      return agent;
    });
  }

  async has(id: unknown): Promise<boolean> {
    if (!validSlugId(id)) return false;
    try {
      return (await this.readAgent(id)) !== null;
    } catch {
      return false;
    }
  }

  readTests(id: unknown): Promise<AgentTestCase[]> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.readAgent(id))) throw new StorageError("invalid");
      const path = join(this.folder(id), "tests.json");
      const info = await this.stat(path);
      if (!info) return [];
      if (!info.isFile() || info.size > MAX_TEST_FILE_SIZE) throw new StorageError("storage");
      return this.readJson(path, (value) => {
        if (!validTestCases(value)) throw new StorageError("invalid");
        return value;
      });
    });
  }

  saveTests(id: unknown, tests: unknown): Promise<void> {
    if (!validSlugId(id) || !validTestCases(tests)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.readAgent(id))) throw new StorageError("invalid");
      await this.replaceFiles(
        this.agentsDirectory,
        this.folder(id),
        { "tests.json": json(tests) },
        { "tests.json": undefined },
      );
    });
  }

  private async testRuns(id: string): Promise<TestRun[]> {
    const path = join(this.folder(id), "test-runs.json");
    const info = await this.stat(path);
    if (!info) return [];
    if (!info.isFile() || info.size > MAX_TEST_FILE_SIZE) throw new StorageError("storage");
    return this.readJson(path, (value) => {
      if (
        !Array.isArray(value) ||
        value.length > MAX_TEST_RUNS ||
        !value.every(
          (run) =>
            run &&
            typeof run === "object" &&
            typeof run.id === "string" &&
            typeof run.startedAt === "string" &&
            Array.isArray(run.results) &&
            run.results.every((result: unknown) => {
              if (!result || typeof result !== "object" || Array.isArray(result)) return false;
              const item = result as Record<string, unknown>;
              return (
                typeof item.caseId === "string" &&
                typeof item.name === "string" &&
                ["passed", "failed", "flagged", "skipped"].includes(item.status as string) &&
                typeof item.answer === "string" &&
                typeof item.durationMs === "number" &&
                Array.isArray(item.checks) &&
                item.checks.every(
                  (check: unknown) =>
                    !!check &&
                    typeof check === "object" &&
                    typeof (check as Record<string, unknown>).passed === "boolean" &&
                    typeof (check as Record<string, unknown>).reason === "string" &&
                    validTestCases([
                      {
                        id: "check",
                        name: "check",
                        prompt: "check",
                        checks: [(check as Record<string, unknown>).check],
                      },
                    ]),
                ) &&
                (item.sessionId === undefined || typeof item.sessionId === "string")
              );
            }),
        )
      )
        throw new StorageError("invalid");
      return value as TestRun[];
    });
  }
  readTestRuns(id: unknown): Promise<TestRun[]> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.readAgent(id))) throw new StorageError("invalid");
      return this.testRuns(id);
    });
  }
  saveTestRun(id: unknown, run: TestRun): Promise<TestRun[]> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.readAgent(id))) throw new StorageError("invalid");
      const runs = [run, ...(await this.testRuns(id))];
      await this.replaceFiles(
        this.agentsDirectory,
        this.folder(id),
        { "test-runs.json": json(runs.slice(0, MAX_TEST_RUNS)) },
        { "test-runs.json": undefined },
      );
      return runs.slice(MAX_TEST_RUNS);
    });
  }

  private async memorySnapshot(id: string): Promise<AgentMemory> {
    if (!(await this.stat(this.folder(id)))?.isDirectory()) throw new StorageError("invalid");
    const path = join(this.folder(id), "memory.md");
    const info = await this.stat(path);
    let text: string;
    if (info) {
      if (!info.isFile()) throw new StorageError("storage");
      const file = await fs.open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const opened = await file.stat();
        if (!opened.isFile()) throw new StorageError("storage");
        text = (await readBounded(file, (MAX_AGENT_MEMORY + 1) * 3, opened.size)).toString("utf8");
      } finally {
        await file.close();
      }
    } else {
      const agent = await this.readAgent(id);
      if (!agent) throw new StorageError("invalid");
      text = agent.memory.seed;
    }
    let end = MAX_AGENT_MEMORY;
    if (
      text.length > end &&
      /[\uD800-\uDBFF]/.test(text[end - 1]) &&
      /[\uDC00-\uDFFF]/.test(text[end])
    )
      end--;
    return { text: text.slice(0, end), overLimit: text.length > MAX_AGENT_MEMORY };
  }

  readMemory(id: unknown): Promise<AgentMemory> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(() => this.memorySnapshot(id));
  }

  private async writeMemory(id: string, text: string): Promise<void> {
    await this.replaceFiles(
      this.agentsDirectory,
      this.folder(id),
      { "memory.md": text },
      { "memory.md": undefined },
    );
  }

  saveMemory(id: unknown, text: unknown): Promise<void> {
    if (!validSlugId(id) || typeof text !== "string" || text.length > MAX_AGENT_MEMORY)
      throw new StorageError("invalid");
    return this.queued(async () => {
      if (!(await this.stat(this.folder(id)))?.isDirectory()) throw new StorageError("invalid");
      await this.writeMemory(id, text);
    });
  }

  appendMemory(id: unknown, entry: unknown): Promise<"added" | "full"> {
    if (!validSlugId(id) || typeof entry !== "string") throw new StorageError("invalid");
    return this.queued(async () => {
      const current = await this.memorySnapshot(id);
      if (current.overLimit) return "full";
      const text = appendMemoryText(current.text, entry);
      if (text.length > MAX_AGENT_MEMORY) return "full";
      await this.writeMemory(id, text);
      return "added";
    });
  }

  private files(agent: Agent & AgentMetadata): Record<string, string> {
    return {
      "agent.json": agentMetadata(agent),
      "identity.json": json({ ...agent.identity, createdAt: agent.createdAt }),
      "harness.md": harnessToConfig(agent.harness),
      "skills.json": json(agent.skills),
      "tools.json": json(agent.tools),
      "memory/config.json": json(agent.memory),
      "backend.json": json({ ...agent.backend, apiKey: agent.hasApiKey ? "keychain" : null }),
    };
  }

  async save(
    rawInput: unknown,
    apiKey?: unknown,
    transfer?: { imported: true; contextFiles: string[] },
  ): Promise<SavedAgent> {
    const {
      contextFiles: _ignored,
      imported: _imported,
      knowledgeBase: _knowledgeBase,
      ...editable
    } = object(rawInput);
    const input: unknown = editable;
    if (!validAgentInput(input) || !validApiKey(apiKey))
      throw new StorageError(
        "invalid",
        undefined,
        "invalid",
        guardrailRulesError(record(input).guardrails),
      );
    const importedPaths = transfer ? validateContextFiles(transfer.contextFiles) : undefined;
    return this.queued(() =>
      this.saveQueued(
        input,
        apiKey,
        transfer ? { contextFiles: importedPaths!, imported: true } : undefined,
      ),
    );
  }

  saveFromBrowser(rawInput: unknown, apiKey?: unknown): Promise<SavedAgent> {
    if (apiKey != null && apiKey !== "") throw new StorageError("desktopOnly");
    return this.queued(async () => {
      const raw = object(rawInput);
      const stored = validSlugId(raw.id) ? await this.readAgent(raw.id) : undefined;
      const safe = prepareAgentSave(rawInput, stored ? { ...stored } : undefined);
      if (safe === undefined) throw new StorageError("desktopOnly");
      const {
        contextFiles: _contextFiles,
        imported: _imported,
        knowledgeBase: _knowledgeBase,
        ...editable
      } = object(safe);
      if (!validAgentInput(editable))
        throw new StorageError(
          "invalid",
          undefined,
          "invalid",
          guardrailRulesError(record(editable).guardrails),
        );
      return this.saveQueued(editable);
    });
  }

  updateGuardrails(id: unknown, rules: unknown): Promise<SavedAgent> {
    if (!validSlugId(id) || !validGuardrailRules(rules))
      throw new StorageError("invalid", undefined, "invalid", guardrailRulesError(rules));
    return this.queued(async () => {
      const current = await this.readAgent(id);
      if (!current || current.imported) throw new StorageError("invalid");
      return this.saveQueued({
        ...agentDraft(current),
        id: current.id,
        createdAt: current.createdAt,
        hasApiKey: current.hasApiKey,
        guardrails: structuredClone(rules),
      });
    });
  }

  private async saveQueued(
    input: AgentInput,
    apiKey?: string,
    transfer?: { imported: true; contextFiles: string[] },
    restore?: { restoredFrom: string; contextFiles: string[]; knowledgeBase?: KnowledgeBase },
  ): Promise<SavedAgent> {
    if (!(await this.stat(this.agentsDirectory))?.isDirectory()) throw new StorageError("storage");
    const updating = "id" in input;
    let id: string;
    const current: Record<string, string | undefined> = {};
    let previous: SavedAgent | null = null;
    if (updating) {
      id = input.id;
      const folder = this.folder(id);
      const info = await this.stat(folder);
      if (!info) throw new StorageError("invalid");
      if (!info.isDirectory()) throw new StorageError("storage");
      const files = await Promise.all(AGENT_FILES.map((name) => this.readFile(join(folder, name))));
      for (const [index, name] of AGENT_FILES.entries()) current[name] = files[index]?.content;
      previous = this.agentFromFiles(id, files);
      const name = record(parseJson(current["identity.json"])).name;
      if (typeof name !== "string" || !name.trim()) throw new StorageError("invalid");
    } else {
      const slug = agentSlug(input.identity.name);
      id = slug;
      for (let suffix = 2; await this.stat(this.folder(id)); suffix++) id = `${slug}-${suffix}`;
    }
    if (input.helpers?.agentIds.includes(id)) throw new StorageError("invalid");
    const hadKey = keyReference(parseJson(current["backend.json"]));
    const metadata = parseJson(current["agent.json"]);
    const reviewing = !transfer && !restore && updating && needsReview(metadata);
    const knowledgeBase = restore ? restore.knowledgeBase : previous?.knowledgeBase;
    const agent: Agent & AgentMetadata = {
      ...input,
      id,
      createdAt: updating
        ? createdAt(parseJson(current["identity.json"]))
        : new Date().toISOString(),
      backend: {
        ...backendFor(input.backend.id, input.backend.model),
        ...(input.backend.id === "codex" &&
        (previous?.backend.modelNotice ?? input.backend.modelNotice)
          ? { modelNotice: previous?.backend.modelNotice ?? input.backend.modelNotice }
          : {}),
      },
      hasApiKey: !!apiKey || hadKey,
      contextFiles:
        restore?.contextFiles ??
        transfer?.contextFiles ??
        normalizeContextFiles(record(metadata).contextFiles),
      ...(knowledgeBase ? { knowledgeBase } : {}),
      ...(transfer || (restore && previous?.imported) ? { imported: true as const } : {}),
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
      written = await this.replaceFiles(
        this.agentsDirectory,
        destination,
        this.files(reviewing ? { ...agent, imported: true } : agent),
        current,
      );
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
        } catch {}
      }
      if (error instanceof KeychainError) throw new StorageError("keychain");
      throw error;
    } finally {
      if (temporary) await this.remove(temporary);
    }
    if (restore && previous?.knowledgeBase?.folder !== agent.knowledgeBase?.folder) {
      await this.resetKnowledge(id, agent.knowledgeBase?.folder);
    }
    if (reviewing)
      written =
        (await this.replaceFiles(this.agentsDirectory, this.folder(id), {
          "agent.json": agentMetadata(agent),
        })) || written;
    let updatedAt: string;
    try {
      updatedAt = written
        ? new Date().toISOString()
        : newestMtime(
            await Promise.all(AGENT_FILES.map((name) => this.stat(join(this.folder(id), name)))),
            agent.createdAt,
          );
    } catch {
      updatedAt = new Date().toISOString();
    }
    try {
      await this.history.recordSave(
        id,
        previous ? versionState(previous) : undefined,
        versionState(agent),
        restore ? "restore" : transfer ? "import" : "save",
        restore?.restoredFrom,
      );
    } catch {
      console.warn(S.agents.versions.recordError);
    }
    return this.metadata(agent, updatedAt);
  }

  versions(id: unknown): Promise<VersionList> {
    return this.queued(() => this.history.list(id));
  }

  version(id: unknown, file: unknown): Promise<VersionDetail> {
    return this.queued(() => this.history.detail(id, file));
  }

  restore(id: unknown, file: unknown): Promise<SavedAgent> {
    return this.queued(async () => {
      const { version } = await this.history.detail(id, file);
      const current = await this.readAgent(id as string);
      if (!current) throw new StorageError("invalid");
      const input = {
        ...agentDraft(version.agent),
        id: current.id,
        createdAt: current.createdAt,
        hasApiKey: current.hasApiKey,
      };
      if (!validAgentInput(input)) throw new StorageError("invalid");
      this.knowledgeIndexes.delete(current.id);
      this.knowledgeVectors.delete(current.id);
      if (versionEqual(versionState(current), stateFromVersion(version))) return current;
      await this.history.preserveCurrent(current.id, versionState(current));
      return this.saveQueued(input, undefined, undefined, {
        restoredFrom: version.savedAt,
        contextFiles: version.contextFiles,
        knowledgeBase: version.knowledgeBase,
      });
    });
  }

  updateContextFiles(
    id: unknown,
    change: (paths: string[]) => Promise<string[]>,
  ): Promise<SavedAgent> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const saved = await this.readAgent(id);
      if (!saved) throw new StorageError("invalid");
      const contextFiles = validateContextFiles(await change([...saved.contextFiles]));
      if (JSON.stringify(contextFiles) === JSON.stringify(saved.contextFiles)) return saved;
      const written = await this.replaceFiles(this.agentsDirectory, this.folder(id), {
        "agent.json": agentMetadata({ ...saved, contextFiles }),
      });
      try {
        await this.history.recordSave(
          id,
          versionState(saved),
          versionState({ ...saved, contextFiles }),
          "save",
        );
      } catch {
        console.warn(S.agents.versions.recordError);
      }
      return {
        ...saved,
        contextFiles,
        updatedAt: written ? new Date().toISOString() : saved.updatedAt,
      };
    });
  }

  setKnowledgeBase(id: unknown, folder: unknown): Promise<SavedAgent> {
    if (!validSlugId(id) || (folder !== null && !validKnowledgeBaseFolder(folder)))
      throw new StorageError("invalid");
    return this.queued(async () => {
      const saved = await this.readAgent(id);
      if (!saved) throw new StorageError("invalid");
      if ((saved.knowledgeBase?.folder ?? null) === folder) return saved;
      const { knowledgeBase: _previous, ...rest } = saved;
      const next = { ...rest, ...(folder === null ? {} : { knowledgeBase: { folder } }) };
      const written = await this.replaceFiles(this.agentsDirectory, this.folder(id), {
        "agent.json": agentMetadata(next),
      });
      await this.resetKnowledge(id, next.knowledgeBase?.folder);
      try {
        await this.history.recordSave(id, versionState(saved), versionState(next), "save");
      } catch {
        console.warn(S.agents.versions.recordError);
      }
      return { ...next, updatedAt: written ? new Date().toISOString() : saved.updatedAt };
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = this.folder(id);
      const hadKey = keyReference(
        parseJson((await this.readFile(join(folder, "backend.json")))?.content),
      );
      await this.removeFolder(this.agentsDirectory, id, async () => {
        this.knowledgeIndexes.delete(id);
        this.knowledgeVectors.delete(id);
        for (const listener of this.knowledgeListeners) listener(id);
        if (hadKey) {
          try {
            await this.keychain.delete(id);
          } catch {}
        }
      });
    });
  }
}
