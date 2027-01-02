import { EventEmitter } from "node:events";
import type { BrowserWindowConstructorOptions, WebContents } from "electron";
import { vi } from "vitest";
import type { Session } from "../src/sessions/session.js";

export const exportNow = new Date(2026, 11, 21, 15, 4, 5);
export function exportSession(): Session {
  const createdAt = new Date(2026, 0, 2, 3, 4, 5).toISOString();
  const messageTime = "2026-02-03T04:05:06.000Z";
  return {
    id: "private-session-id",
    agentId: "private-agent-id",
    agentName: "Ada",
    agentBackend: "claude",
    title: "A conversation",
    createdAt,
    updatedAt: "2026-03-04T05:06:07.000Z",
    projectId: "private-project-id",
    cliSessionId: "private-cli-id",
    usage: { tokensIn: 987654, tokensOut: 876543, model: "private-model", estimatedCost: 765432 },
    messages: [
      {
        id: "private-user-id",
        role: "user",
        text: "Hello\n  keep this spacing",
        createdAt: messageTime,
      },
      {
        id: "private-reply-id",
        role: "agent",
        text: "### Answer\n\n- First\n- Second\n\n```ts\nconst n = 1;\n```",
        createdAt: messageTime,
      },
      { id: "private-notice-id", role: "notice", text: "Memory updated.", createdAt: messageTime },
      {
        id: "private-tool-id",
        role: "tool",
        text: "private-tool-output",
        createdAt: messageTime,
        tool: {
          name: "Read file",
          type: "file",
          input: "private-tool-input",
          detail: "private-tool-detail",
          status: "ok",
          durationMs: 654321,
        },
      },
      {
        id: "private-failed-id",
        role: "agent",
        text: "Partial **reply**",
        failed: true,
        createdAt: messageTime,
      },
    ],
  };
}

export const privateExportValues = [
  "private-",
  "987654",
  "876543",
  "765432",
  "654321",
  "2026-02-03",
  "2026-03-04",
  "tokensIn",
  "tokensOut",
  "estimatedCost",
];

export function fakePdfWindow() {
  const loadFile = vi.fn(async (_path: string) => {});
  const printToPDF = vi.fn<WebContents["printToPDF"]>(async () => Buffer.from("fake PDF bytes"));
  const request = vi.fn<WebContents["session"]["webRequest"]["onBeforeRequest"]>();
  const permissions = vi.fn<WebContents["session"]["setPermissionRequestHandler"]>();
  const popup = vi.fn<WebContents["setWindowOpenHandler"]>();
  class Window {
    static instances: Window[] = [];
    destroyed = false;
    events = Object.assign(new EventEmitter(), {
      printToPDF,
      setWindowOpenHandler: popup,
      session: {
        webRequest: { onBeforeRequest: request },
        setPermissionRequestHandler: permissions,
      },
    });
    webContents = this.events as unknown as WebContents;
    loadFile = loadFile;
    isDestroyed = () => this.destroyed;
    destroy = vi.fn(() => {
      this.destroyed = true;
    });
    constructor(public options: BrowserWindowConstructorOptions) {
      Window.instances.push(this);
    }
  }
  return { Window, loadFile, printToPDF, request, permissions, popup };
}
