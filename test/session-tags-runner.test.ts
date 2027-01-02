import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { savedAgent } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
let runner: ReturnType<typeof createSessionRunner> | undefined;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-tags-turn-"));
});
afterEach(async () => {
  runner?.stopAll();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it.each([{ tags: ["draft", "bug"] }, { tags: [] }])(
  "keeps a mid-stream tag edit $tags when the turn finishes",
  async ({ tags }) => {
    const claude = claudeFixture(),
      codex = codexFixture(),
      gemini = geminiFixture();
    vi.spyOn(claude.cli, "status").mockResolvedValue({
      installed: true,
      signedIn: true,
      tokenSaved: false,
    });
    const agent = savedAgent();
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    const saved = await sessions.create({
      agentId: agent.id,
      agentName: "Ada",
      agentBackend: "claude",
      text: "Earlier",
    });
    await sessions.setTags(saved.id, ["old"]);
    const child = sessionSpawnFixture();
    runner = createSessionRunner({
      sessions,
      agents: {
        list: async () => [agent],
        readMemory: async () => ({ text: "", overLimit: false }),
        claimCodexModelNotice: async () => false,
        appendMemory: async () => "added",
      },
      projects: { list: async () => [] },
      claudeCli: claude.cli,
      codexCli: codex.cli,
      geminiCli: gemini.cli,
      workspace: await sessions.ensureWorkspace(),
      spawn: child.start,
      kill: vi.fn<typeof process.kill>(() => true),
    });
    const events: SessionEvent[] = [];
    await runner.send(saved.id, { agentId: agent.id, text: "Next" }, (event) => events.push(event));
    await vi.waitFor(() => expect(child.start).toHaveBeenCalledOnce());
    child.line({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "Streaming" } },
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === "delta")).toBe(true));
    expect(runner.busy()).toBe(true);
    await sessions.setTags(saved.id, tags);
    child.line({
      type: "result",
      subtype: "success",
      result: "Finished reply",
      session_id: "thread",
    });
    await vi.waitFor(() => expect(runner?.busy()).toBe(false));
    expect(events.at(-1)?.type).toBe("done");
    const reopened = await new SessionFileStore(root).get(saved.id);
    expect(reopened.tags ?? []).toEqual(tags);
    if (!tags.length) expect(reopened).not.toHaveProperty("tags");
    expect(reopened.messages.at(-1)?.text).toBe("Finished reply");
    expect(reopened.cliSessionId).toBe("thread");
  },
);
