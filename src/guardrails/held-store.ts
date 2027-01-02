import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, json } from "../safe-directory.js";
import { StorageError } from "../storage-result.js";
import { validSlugId } from "../text-validation.js";
import type { SavedSchedule } from "../schedules/schedule.js";
import type { SessionFileStore } from "../session-files.js";
import { traceText } from "../sessions/session-trace.js";
import { S } from "../strings.js";

export type DeliveryKind = "file" | "webhook" | "notification";
type DeliveryState = "pending" | "started" | "done";
export interface HeldItem {
  id: string;
  agentId: string;
  agentName: string;
  source: string;
  createdAt: string;
  response: string;
  rules: string[];
  sessionId?: string;
  schedule?: SavedSchedule;
  projectPath?: string;
  deliveries: Partial<Record<DeliveryKind, DeliveryState>>;
}
export type HeldInput = Omit<HeldItem, "id" | "deliveries">;
export type HeldDelivery = (item: HeldItem, kind: DeliveryKind) => Promise<string | undefined>;

export async function heldAgentName(
  agents: { get(id: string): Promise<{ identity: { name: string } } | undefined | null> },
  id: string,
): Promise<string> {
  return (await agents.get(id))?.identity.name ?? id;
}

export class HeldStore extends SafeDirectory {
  private readonly directory = join(this.root, "held");
  constructor(
    root: string,
    private readonly sessions?: Pick<SessionFileStore, "trace" | "writeTrace">,
    private readonly onChanged?: () => void,
  ) {
    super(root);
  }
  private changed() {
    try {
      this.onChanged?.();
    } catch {}
  }
  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }
  private async get(id: unknown): Promise<HeldItem> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.readJson(join(this.directory, id, "held.json"), (value) => {
      if (!value || typeof value !== "object" || (value as HeldItem).id !== id)
        throw new StorageError("invalid");
      return value as HeldItem;
    });
  }
  list(): Promise<HeldItem[]> {
    return this.queued(async () =>
      (
        await this.listJsonFolders(this.directory, "held.json", (value) => {
          if (!value || typeof value !== "object") throw new StorageError("invalid");
          return value as HeldItem;
        })
      ).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }
  add(input: HeldInput): Promise<HeldItem> {
    return this.queued(async () => {
      const id = randomUUID();
      const output = input.schedule?.output;
      const deliveries: HeldItem["deliveries"] = {
        ...(output?.file ? { file: "pending" } : {}),
        ...(output?.webhook ? { webhook: "pending" } : {}),
        ...(output?.notify ? { notification: "pending" } : {}),
      };
      const item: HeldItem = { ...input, id, deliveries };
      await this.createFolder(this.directory, id, { "held.json": json(item) });
      this.changed();
      return item;
    });
  }
  private async save(item: HeldItem) {
    await this.replaceFiles(this.directory, join(this.directory, item.id), {
      "held.json": json(item),
    });
  }
  private async trace(item: HeldItem, outcome: "approved" | "discarded") {
    if (!item.sessionId || !this.sessions) return;
    try {
      const trace = await this.sessions.trace(item.sessionId);
      if (!trace || trace.steps.length >= 10000) return;
      const time = new Date().toISOString();
      trace.steps.push({
        kind: "guardrail",
        startedAt: time,
        endedAt: time,
        durationMs: 0,
        rules: item.rules.map((name) => traceText(name)),
        action: "hold",
        outcome,
      });
      await this.sessions.writeTrace(item.sessionId, trace, trace.steps.length - 1);
    } catch {}
  }
  approve(
    id: unknown,
    deliver: HeldDelivery,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.queued(async () => {
      const item = await this.get(id);
      const order = ["file", "notification", "webhook"] as const;
      function withWaiting(kind: DeliveryKind, error: string) {
        const waiting = order
          .slice(order.indexOf(kind) + 1)
          .filter((next) => item.deliveries[next] === "pending");
        return waiting.length
          ? S.guardrails.deliveriesWaiting(
              error,
              waiting.map((next) => S.guardrails.deliveryNames[next]).join(", "),
            )
          : error;
      }
      for (const kind of order) {
        if (item.deliveries[kind] === "done" || item.deliveries[kind] === undefined) continue;
        if (item.deliveries[kind] === "started")
          return { ok: false, error: withWaiting(kind, S.guardrails.deliveryUnknown) };
        item.deliveries[kind] = "started";
        await this.save(item);
        let error: string | undefined;
        try {
          error = await deliver(item, kind);
        } catch {
          error = S.guardrails.deliveryUnknown;
        }
        if (error) {
          if (error !== S.guardrails.deliveryUnknown) {
            item.deliveries[kind] = "pending";
            await this.save(item);
          }
          return { ok: false, error: withWaiting(kind, error) };
        }
        item.deliveries[kind] = "done";
        await this.save(item);
      }
      await this.trace(item, "approved");
      await this.removeFolder(this.directory, item.id);
      this.changed();
      return { ok: true };
    });
  }
  discard(id: unknown): Promise<void> {
    return this.queued(async () => {
      const item = await this.get(id);
      await this.trace(item, "discarded");
      await this.removeFolder(this.directory, item.id);
      this.changed();
    });
  }
}
