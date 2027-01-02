// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LoomBridge } from "../src/bridge.js";
import type { ScheduleBridge } from "../src/schedules/bridge.js";
import {
  scheduleView,
  type ScheduleSaveInput,
  type ScheduleStatus,
  type ScheduleView,
} from "../src/schedules/schedule.js";
import { MAX_WATCH_PATH, MAX_WATCH_PATTERN } from "../src/schedules/watch-pattern.js";
import { S } from "../src/strings.js";
import { SchedulesScreen } from "../ui/src/schedules/schedules-screen";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { savedAgent } from "./agent-fixtures.js";

const text = S.schedules;
const saved: ScheduleView = scheduleView({
  ...scheduleInput(),
  id: "review",
  createdAt: scheduleDate,
  updatedAt: scheduleDate,
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(scheduleDate);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function fixture(initial: ScheduleView = saved, status: ScheduleStatus = { running: false }) {
  const onDirtyChange = vi.fn();
  const bridge = {
    list: vi.fn(async () => ({ ok: true as const, value: [initial] })),
    keychainAvailable: vi.fn(async () => ({ ok: true as const, value: false })),
    notificationsSupported: vi.fn(async () => ({ ok: true as const, value: false })),
    listRuns: vi.fn(async () => ({
      ok: true as const,
      value: [scheduleRun({ file: "/tmp/inbox/report.pdf" })],
    })),
    status: vi.fn(async () => ({ ok: true as const, value: status })),
    chooseFolder: vi.fn(async (): ReturnType<ScheduleBridge["chooseFolder"]> => ({
      ok: true,
      value: "/tmp/Chosen",
    })),
    update: vi.fn(async (id: string, input: ScheduleSaveInput) => ({
      ok: true as const,
      value: { ...initial, ...input, id } as ScheduleView,
    })),
    runNow: vi.fn(),
    skipNext: vi.fn(),
    onRunsChanged: vi.fn(() => () => {}),
    onStatusChanged: vi.fn(() => () => {}),
  };
  window.loom = { schedules: bridge } as unknown as LoomBridge;
  await act(async () => {
    render(
      createElement(SchedulesScreen, {
        id: initial.id,
        resources: {
          agents: [savedAgent()],
          projects: [],
          templates: [],
          agentsLoading: false,
          projectsLoading: false,
          templatesLoading: false,
          agentsError: false,
          projectsError: false,
          templatesError: false,
        },
        navigate: vi.fn(),
        onDirtyChange,
      }),
    );
  });
  const selectWatch = async () => {
    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("tab", { name: text.watch.title }), {
        button: 0,
        ctrlKey: false,
      });
    });
  };
  const change = async (label: string, value: string) => {
    await act(async () => {
      fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
    });
  };
  const click = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };
  return { bridge, selectWatch, change, click, onDirtyChange };
}
const saveButton = () => screen.getByRole("button", { name: text.form.save }) as HTMLButtonElement;
it("adds the picker, fields and hints, previews the trigger, and saves trimmed inputs", async () => {
  const f = await fixture();
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  await f.selectWatch();
  expect(text.watch.hint).toContain(
    "The file name is inserted into the prompt as written, so only watch folders you trust.",
  );
  expect(screen.getByText(text.watch.hint)).toBeTruthy();
  expect(screen.getByPlaceholderText("*.pdf")).toBeTruthy();
  expect(saveButton().disabled).toBe(true);
  await f.change(text.watch.folder, " /tmp/Inbox ");
  await f.change(text.watch.pattern, " *.pdf ");
  expect(screen.getByText("When a new file appears in Inbox matching *.pdf")).toBeTruthy();
  expect(saveButton().disabled).toBe(false);
  await f.click(text.form.save);
  expect(f.bridge.update).toHaveBeenCalledWith(
    saved.id,
    expect.objectContaining({ trigger: { kind: "watch", folder: "/tmp/Inbox", pattern: "*.pdf" } }),
  );
  expect((screen.getByRole("textbox", { name: text.watch.folder }) as HTMLInputElement).value).toBe(
    "/tmp/Inbox",
  );
  expect(f.onDirtyChange).toHaveBeenLastCalledWith(false);
});
it.each([
  [text.watch.folder, "relative", text.watch.folderInvalid],
  [text.watch.folder, "/tmp/a\x01", text.watch.folderInvalid],
  [text.watch.folder, "/" + "a".repeat(4096), text.watch.folderInvalid],
  [text.watch.pattern, "a/b", text.watch.patternInvalid],
  [text.watch.pattern, "a\\b", text.watch.patternInvalid],
  [text.watch.pattern, "a".repeat(201), text.watch.patternInvalid],
])("shows the inline error for invalid %s", async (label, value, error) => {
  const f = await fixture();
  await f.selectWatch();
  await f.change(text.watch.folder, "/tmp/Inbox");
  await f.change(label, value);
  expect(screen.queryByText(error)).toBeNull();
  await act(async () => {
    fireEvent.blur(screen.getByRole("textbox", { name: label }));
  });
  expect(screen.getByText(error)).toBeTruthy();
  expect(saveButton().disabled).toBe(true);
  expect(f.bridge.update).not.toHaveBeenCalled();
});
it("chooses a folder through IPC, keeps it on cancel, and shows safe picker failures", async () => {
  const f = await fixture();
  await f.selectWatch();
  await f.click(text.watch.choose);
  expect(f.bridge.chooseFolder).toHaveBeenCalledOnce();
  const folder = screen.getByRole("textbox", { name: text.watch.folder }) as HTMLInputElement;
  expect(folder.value).toBe("/tmp/Chosen");
  f.bridge.chooseFolder.mockResolvedValueOnce({ ok: true, value: undefined });
  await f.click(text.watch.choose);
  expect(folder.value).toBe("/tmp/Chosen");
  f.bridge.chooseFolder.mockRejectedValueOnce(new Error("private"));
  await f.click(text.watch.choose);
  expect(screen.getByText(text.watch.chooseError)).toBeTruthy();
  expect(screen.queryByText("private")).toBeNull();
});
it("shows the watch error with its path, disables Run now, hides skip, and labels the history file", async () => {
  const initial = {
    ...saved,
    trigger: { kind: "watch", folder: "/tmp/Inbox", pattern: "*.pdf" },
  } as const;
  const f = await fixture(initial, {
    running: false,
    watchError: text.watch.denied,
    nextRun: scheduleDate,
    skippedRun: scheduleDate,
  });
  expect(
    (screen.getByRole("button", { name: text.controls.runNow }) as HTMLButtonElement).disabled,
  ).toBe(true);
  const hint = screen.getByText(text.controls.watch);
  expect(
    screen.getByRole("button", { name: text.controls.runNow }).getAttribute("aria-describedby"),
  ).toBe(hint.id);
  expect(hint.id).not.toBe("");
  expect(screen.queryByRole("button", { name: /Skip/ })).toBeNull();
  expect(
    screen.getByText(text.watch.detailError(text.watch.denied, "/tmp/Inbox")).getAttribute("role"),
  ).toBe("alert");
  expect(screen.getByText("report.pdf").getAttribute("title")).toBe("/tmp/inbox/report.pdf");
  expect(
    screen.getByText("Ada · " + text.watch.summary("Inbox", "*.pdf").slice(0, 29) + "…"),
  ).toBeTruthy();
  expect(f.bridge.runNow).not.toHaveBeenCalled();
});
it("allows an empty pattern and opens the saved watch tab", async () => {
  const initial = { ...saved, trigger: { kind: "watch", folder: "/tmp/Inbox" } } as const;
  const f = await fixture(initial);
  expect(screen.getByRole("tab", { name: text.watch.title }).getAttribute("aria-selected")).toBe(
    "true",
  );
  await f.change(text.watch.pattern, "   ");
  await f.click(text.form.save);
  expect(f.bridge.update).toHaveBeenCalledWith(
    saved.id,
    expect.objectContaining({ trigger: { kind: "watch", folder: "/tmp/Inbox" } }),
  );
});

it("keeps untouched watch errors hidden, blocks invalid saves, and shows errors on submit", async () => {
  const f = await fixture();
  await f.selectWatch();
  expect(screen.queryByText(text.watch.folderInvalid)).toBeNull();
  expect(saveButton().disabled).toBe(true);
  await f.change(text.watch.pattern, "bad/pattern");
  expect(screen.queryByText(text.watch.patternInvalid)).toBeNull();
  await act(async () => {
    fireEvent.submit(saveButton().closest("form")!);
  });
  expect(screen.getByText(text.watch.folderInvalid)).toBeTruthy();
  expect(screen.getByText(text.watch.patternInvalid)).toBeTruthy();
  expect(f.bridge.update).not.toHaveBeenCalled();
});
it("limits folder and pattern inputs to their stored maximum lengths", async () => {
  const f = await fixture();
  await f.selectWatch();
  expect(
    (screen.getByRole("textbox", { name: text.watch.folder }) as HTMLInputElement).maxLength,
  ).toBe(MAX_WATCH_PATH);
  expect(
    (screen.getByRole("textbox", { name: text.watch.pattern }) as HTMLInputElement).maxLength,
  ).toBe(MAX_WATCH_PATTERN);
});
it("truncates a long folder summary in the list while keeping the form preview complete", async () => {
  const folder = "very-long-folder-name-".repeat(10);
  await fixture({ ...saved, trigger: { kind: "watch", folder: `/tmp/${folder}` } });
  const summary = text.watch.summary(folder);
  expect(document.querySelector(".schedule-row-meta")?.textContent).toBe(
    `Ada · ${summary.slice(0, 29)}…`,
  );
  expect(screen.getByText(summary)).toBeTruthy();
});
