import { expect, it } from "vitest";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { traceText, normalizeTrace } from "../src/sessions/session-trace.js";
import { SessionFileStore } from "../src/session-files.js";

it("redacts secrets before truncating text on UTF-8 boundaries", () => {
  const text = traceText('sk-1234567890 Bearer secret-value api_key=private ' + 'é'.repeat(5000));
  expect(text).not.toContain('1234567890'); expect(text).not.toContain('secret-value'); expect(text).not.toContain('private');
  expect(traceText('{"OPENAI_API_KEY":"two secret words", "token": "sensitive value"}')).not.toMatch(/two secret words|sensitive value/);
  expect(text).toContain('[redacted]'); expect(text).toContain('[truncated]');
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096 + Buffer.byteLength(' [truncated]'));
});
it("loads absent or corrupt traces without affecting the session", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'loom-trace-'));
  try {
    const store = new SessionFileStore(root); await store.initialize();
    const session = await store.create({ agentId: 'ada', agentName: 'Ada', agentBackend: 'claude', text: 'Hello' });
    expect(await store.trace(session.id)).toBeNull();
    await fs.writeFile(join(root, 'sessions', session.id, 'trace.json'), '{bad');
    expect(await store.trace(session.id)).toBeNull(); expect((await store.get(session.id)).id).toBe(session.id);
    expect(() => normalizeTrace({ version: 1, sessionId: session.id, startedAt: new Date().toISOString(), end: { reason: 'finished' }, steps: [{ kind: 'bad' }] })).toThrow();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it("redacts JSON keys and query tokens", () => {
  expect(traceText('{"api_key": "x"} token=abc')).toBe('{"api_key": "[redacted]"} token=[redacted]');
});
