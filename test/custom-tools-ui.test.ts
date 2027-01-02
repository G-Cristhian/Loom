// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement, useState } from "react";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CustomToolsEditor, absoluteToolPath } from "../ui/src/builder/custom-tools-editor";
import { App } from "../ui/src/App";
import type { CustomTool } from "../src/tools/custom-tool.js";
import { createAgentDraft } from "../src/agents/agent.js";
import { S } from "../src/strings.js";
import { agentInput, deferred, savedAgent } from "./agent-fixtures.js";
import { button, installFakeBridge, openSection, select, textbox } from "./fake-bridge.js";
import type { Session, SessionMessage } from "../src/sessions/session.js";

const s = S.tools.custom;
const file: CustomTool = {
  id: "read",
  name: "read",
  description: "Read fixture",
  type: "file",
  path: "/fixture/file",
};
const fakes: Awaited<ReturnType<typeof installFakeBridge>>[] = [];
afterEach(() => {
  cleanup();
  for (const fake of fakes.splice(0)) fake.sessionRunner.stopAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
function editor(initial: CustomTool[] = []) {
  const changed = vi.fn();
  function Wrapper() {
    const [tools, setTools] = useState(initial);
    return createElement(CustomToolsEditor, {
      tools,
      onChange: (tools) => {
        changed(tools);
        setTools(tools);
      },
    });
  }
  render(createElement(Wrapper));
  return changed;
}
const change = (label: string, value: string) =>
  fireEvent.change(textbox(label), { target: { value } });
async function bridge() {
  const f = await installFakeBridge([savedAgent()]);
  fakes.push(f);
  return f;
}

it("always shows the warning, creates HTTP tools with headers, edits by stable id, and confirms deletion", async () => {
  const changed = editor();
  const user = userEvent.setup();
  expect(screen.getByRole("note").textContent).toBe(s.warning);
  await user.click(button(s.add));
  expect(button(s.save).disabled).toBe(true);
  change(s.name, "lookup");
  change(s.description, " Fetch information ");
  change(s.url, "http://127.0.0.1/api");
  await user.selectOptions(select(s.method), "PATCH");
  await user.click(button(s.addHeader));
  expect(screen.getByText(s.headersHint)).toBeTruthy();
  expect(button(s.save).disabled).toBe(true);
  change(s.headerName, "X-Fixture");
  change(s.headerValue, "plain text");
  await user.click(button(s.save));
  const tool = changed.mock.calls[0][0][0];
  expect(tool).toMatchObject({
    id: expect.stringMatching(/^[a-z0-9-]+$/),
    name: "lookup",
    description: "Fetch information",
    type: "http",
    method: "PATCH",
    url: "http://127.0.0.1/api",
    headers: [{ name: "X-Fixture", value: "plain text" }],
  });
  expect(screen.getByText("lookup")).toBeTruthy();
  expect(screen.getByText(s.types.http)).toBeTruthy();
  await user.click(button(S.common.edit));
  change(s.description, "Changed");
  await user.click(button(s.removeHeader));
  await user.click(button(s.save));
  expect(changed.mock.lastCall?.[0][0]).toEqual({ ...tool, description: "Changed", headers: [] });
  await user.click(button(S.common.delete));
  let dialog = within(screen.getByRole("dialog", { name: s.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: s.cancel }));
  expect(changed).toHaveBeenCalledTimes(2);
  expect(screen.getByText("lookup")).toBeTruthy();
  await user.click(button(S.common.delete));
  dialog = within(screen.getByRole("dialog", { name: s.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.common.delete }));
  expect(changed.mock.lastCall?.[0]).toEqual([]);
  expect(screen.queryByText("lookup")).toBeNull();
});
it.each(["script", "file"] as const)(
  "shows %s fields and saves only the chosen type's configuration",
  async (type) => {
    const changed = editor();
    const user = userEvent.setup();
    await user.click(button(s.add));
    await user.selectOptions(select(s.type), type);
    expect(screen.queryByRole("textbox", { name: s.url })).toBeNull();
    expect(screen.queryByRole("combobox", { name: s.method })).toBeNull();
    change(s.name, "local_tool");
    change(s.description, "Local action");
    change(s.path, "/tmp/fixture");
    if (type === "script") change(s.args, "one\nspace value\n--flag");
    else expect(screen.queryByRole("textbox", { name: s.args })).toBeNull();
    await user.click(button(s.save));
    expect(changed.mock.lastCall?.[0][0]).toEqual({
      id: expect.any(String),
      name: "local_tool",
      description: "Local action",
      type,
      path: "/tmp/fixture",
      ...(type === "script" ? { args: ["one", "space value", "--flag"] } : {}),
    });
  },
);
it("cancel discards a new tool and leaves an edited tool unchanged", async () => {
  const changed = editor([file]);
  const user = userEvent.setup();
  await user.click(button(s.add));
  change(s.name, "discard");
  await user.click(button(s.cancel));
  await user.click(button(S.common.edit));
  change(s.description, "discard");
  await user.click(button(s.cancel));
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByText(file.description)).toBeTruthy();
});
it("shows inline validation errors for names, descriptions, URLs, headers, paths and arguments", async () => {
  editor([file]);
  const user = userEvent.setup();
  await user.click(button(s.add));
  change(s.name, "read");
  change(s.description, "x".repeat(501));
  change(s.url, "file:///fixture");
  for (const field of ["name", "description", "url"] as const)
    expect(screen.getByText(s.errors[field])).toBeTruthy();
  expect(textbox(s.name).getAttribute("aria-invalid")).toBe("true");
  expect(button(s.save).disabled).toBe(true);
  change(s.name, "valid_name");
  change(s.description, "valid");
  change(s.url, "http://127.0.0.1");
  await user.click(button(s.addHeader));
  change(s.headerName, "Bad Header");
  expect(screen.getByText(s.errors.headers)).toBeTruthy();
  expect(button(s.save).disabled).toBe(true);
  await user.click(button(s.removeHeader));
  expect(button(s.save).disabled).toBe(false);
  await user.selectOptions(select(s.type), "script");
  change(s.path, "relative");
  change(s.args, Array(21).fill("arg").join("\n"));
  expect(screen.getByText(s.errors.path)).toBeTruthy();
  expect(screen.getByText(s.errors.args)).toBeTruthy();
  expect(button(s.save).disabled).toBe(true);
  change(s.path, "/tmp/fixture");
  change(s.args, "a".repeat(1001));
  expect(screen.getByText(s.errors.args)).toBeTruthy();
  change(s.args, "valid");
  expect(button(s.save).disabled).toBe(false);
});
it("disables adding tools at 20 while allowing edits", () => {
  editor(Array.from({ length: 20 }, (_, i) => ({ ...file, id: `file-${i}`, name: `file_${i}` })));
  expect(button(s.add).disabled).toBe(true);
  expect(screen.getByText(s.limit)).toBeTruthy();
  expect(
    (screen.getAllByRole("button", { name: S.common.edit })[0] as HTMLButtonElement).disabled,
  ).toBe(false);
});
it.each([
  ["/absolute", false, true],
  ["relative", false, false],
  ["C:\\path", false, false],
  ["C:\\path", true, true],
  ["C:path", true, false],
  ["\\rooted", true, true],
  ["\\\\server\\share", true, true],
])("mirrors platform absolute paths for %s, Windows=%s", (path, windows, valid) => {
  expect(absoluteToolPath(path as string, windows as boolean)).toBe(valid);
});
it("saves custom tools through the agent form and lists them with the warning on the profile", async () => {
  const f = await bridge();
  const user = userEvent.setup();
  history.replaceState(null, "", "#/agents/ada/edit");
  render(createElement(App));
  await screen.findByRole("heading", { name: S.common.editAgent, level: 1 });
  await openSection(user, "tools");
  await user.click(button(s.add));
  change(s.name, "read_fixture");
  change(s.description, "Read fixture file");
  await user.selectOptions(select(s.type), "file");
  change(s.path, join(f.root, "fixture.txt"));
  await user.click(button(s.save));
  await user.click(button(S.edit.save));
  await screen.findByRole("heading", { name: "Ada", level: 1 });
  const profile = await screen.findByRole("region", { name: S.builder.sections.tools });
  expect(within(profile).getByText("read_fixture")).toBeTruthy();
  expect(within(profile).getByText(s.types.file)).toBeTruthy();
  expect(within(profile).getByRole("note").textContent).toBe(s.profileWarning);
  expect(within(profile).queryByRole("button", { name: S.common.edit })).toBeNull();
  expect((await f.store.list())[0].tools.custom).toHaveLength(1);
});

it("renders live tool rows collapsed, expands plain input and output, and keeps Send disabled until the chain ends", async () => {
  const f = await bridge();
  const path = join(f.root, "fixture.txt");
  await fs.writeFile(path, "**plain output**\n<code>fixture</code>");
  const agent = (await f.store.list())[0];
  await f.store.save({
    ...agentInput(agent),
    tools: { ...agent.tools, custom: [{ ...file, path }] },
  });
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const session = await f.sessionStore.create({
    agentId: agent.id,
    agentName: "Ada",
    agentBackend: "claude",
    text: "Initial",
  });
  history.replaceState(null, "", `#/sessions/${session.id}`);
  render(createElement(App));
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: session.title });
  await user.type(textbox(S.sessions.message), "Read it");
  await user.click(button(S.sessions.send));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      session_id: "fixture-thread",
      result: 'Reading now\n```loom-tool\n{"tool":"read","input":"**plain input**"}\n```',
    }),
  );
  const details = (await screen.findByLabelText(s.row("read"))) as HTMLDetailsElement;
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("Reading now")).toBeTruthy();
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")!.textContent).toContain(s.types.file);
  expect(details.querySelector("summary")!.textContent).toContain(s.statuses.ok);
  expect(details.querySelector("summary")!.textContent).toContain("File read");
  expect(details.querySelector("summary")!.textContent).toMatch(/\d+ ms/);
  expect(textbox(S.sessions.message).disabled).toBe(true);
  expect(button(S.sessions.send).disabled).toBe(true);
  await user.click(details.querySelector("summary")!);
  expect(details.open).toBe(true);
  expect(within(details).getByText("**plain input**").tagName).toBe("PRE");
  expect(details.querySelectorAll("pre")[1].textContent).toBe(
    "**plain output**\n<code>fixture</code>",
  );
  expect(details.querySelectorAll("pre strong, pre code")).toHaveLength(0);
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      session_id: "fixture-thread",
      result: "Finished reading",
    }),
  );
  expect(await screen.findByText("Finished reading")).toBeTruthy();
  expect(textbox(S.sessions.message).disabled).toBe(false);
  const saved = await f.sessionStore.get(session.id);
  expect(saved.messages.filter(({ role }) => role === "user")).toHaveLength(2);
});
it("merges all mid-chain events arriving during a session load and ignores duplicate terminal rows", async () => {
  const f = await bridge();
  const session = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Question",
  });
  const pending = deferred<{ ok: true; value: Session }>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  history.replaceState(null, "", `#/sessions/${session.id}`);
  render(createElement(App));
  await waitFor(() => expect(f.sessions.get).toHaveBeenCalled());
  const rows: SessionMessage[] = [
    { id: "agent-text", role: "agent", text: "Reading", createdAt: session.createdAt },
    {
      id: "tool-one",
      role: "tool",
      text: "One",
      createdAt: session.createdAt,
      tool: { name: "read", type: "file", status: "ok", durationMs: 1 },
    },
    {
      id: "tool-two",
      role: "tool",
      text: "Two",
      createdAt: session.createdAt,
      tool: {
        name: "read",
        type: "file",
        status: "refused",
        detail: "Tool limit reached",
        durationMs: 0,
      },
    },
  ];
  await act(async () => {
    for (const message of rows) f.emitSession({ sessionId: session.id, type: "message", message });
    pending.resolve({ ok: true, value: session });
  });
  expect(await screen.findByText("Reading")).toBeTruthy();
  expect(screen.getAllByLabelText(s.row("read"))).toHaveLength(2);
  expect(textbox(S.sessions.message).disabled).toBe(true);
  await act(async () => f.emitSession({ sessionId: session.id, type: "done", message: rows[2] }));
  expect(screen.getAllByLabelText(s.row("read"))).toHaveLength(2);
  await waitFor(() => expect(textbox(S.sessions.message).disabled).toBe(false));
});
it("does not show the profile warning for an agent without custom tools", async () => {
  await bridge();
  history.replaceState(null, "", "#/agents/ada");
  render(createElement(App));
  const profile = await screen.findByRole("region", { name: S.builder.sections.tools });
  expect(within(profile).queryByRole("note")).toBeNull();
  expect(createAgentDraft().tools.custom).toEqual([]);
});

it("rejects control characters in header values in the form while allowing tab", async () => {
  editor([
    {
      id: "http",
      name: "http",
      description: "Fixture",
      type: "http",
      url: "http://127.0.0.1",
      method: "GET",
      headers: [{ name: "X-Fixture", value: "valid" }],
    },
  ]);
  await userEvent.setup().click(button(S.common.edit));
  for (const value of ["a\0b", "a\u0001b", "a\u000bb", "a\u001fb", "a\u007fb", "a\u0085b"]) {
    change(s.headerValue, value);
    expect(screen.getByText(s.errors.headers)).toBeTruthy();
    expect(button(s.save).disabled).toBe(true);
  }
  change(s.headerValue, "a\tb");
  expect(button(s.save).disabled).toBe(false);
  expect(screen.getByText(s.headersHint).textContent).toContain(
    "included if you export your profile",
  );
});
it.each(["one\n\ntwo\n\n", "\n\n"])(
  "drops trailing empty arguments while retaining middle ones for %j",
  async (text) => {
    const changed = editor([{ ...file, type: "script", args: [] }]);
    const user = userEvent.setup();
    await user.click(button(S.common.edit));
    change(s.args, text);
    expect(textbox(s.args).value).toBe(text);
    await user.click(button(s.save));
    expect(changed.mock.lastCall?.[0][0].args).toEqual(
      text.startsWith("one") ? ["one", "", "two"] : [],
    );
  },
);
it.each([
  s.details.unknown,
  s.details.invalidJson,
  s.details.invalidTool,
  s.details.invalidInput,
  s.details.inputLimit,
])("hides the stored fallback type for %s", async (detail) => {
  const f = await bridge();
  const session = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Question",
  });
  await f.sessionStore.appendMessage(session.id, {
    id: "refusal",
    role: "tool",
    text: "",
    createdAt: session.createdAt,
    tool: { name: "bad", type: "file", status: "refused", detail, durationMs: 0 },
  });
  history.replaceState(null, "", `#/sessions/${session.id}`);
  render(createElement(App));
  const row = await screen.findByLabelText(s.row("bad"));
  expect(row.querySelector("summary")!.textContent).not.toContain(s.types.file);
  expect(row.querySelector("summary")!.textContent).toContain(detail);
});
it.each(["done", "error"] as const)(
  "retains and deduplicates rows when %s arrives before an older fetch settles",
  async (type) => {
    const f = await bridge();
    const session = await f.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "Question",
    });
    const pending = deferred<{ ok: true; value: Session }>();
    f.sessions.get.mockReturnValueOnce(pending.promise);
    history.replaceState(null, "", `#/sessions/${session.id}`);
    render(createElement(App));
    await waitFor(() => expect(f.sessions.get).toHaveBeenCalledOnce());
    const row: SessionMessage = {
      id: "live-tool",
      role: "tool",
      text: "Result",
      createdAt: session.createdAt,
      tool: { name: "read", type: "file", status: "ok", durationMs: 1 },
    };
    await f.sessionStore.appendMessage(session.id, row);
    if (type === "error")
      await f.sessionStore.appendMessage(session.id, {
        id: "partial",
        role: "agent",
        failed: true,
        text: "Stored partial answer",
        createdAt: session.createdAt,
      });
    await act(async () => {
      f.emitSession({ sessionId: session.id, type: "message", message: row });
      f.emitSession({ sessionId: session.id, type: "message", message: row });
      f.emitSession(
        type === "done"
          ? { sessionId: session.id, type, message: row }
          : { sessionId: session.id, type, code: "failed" },
      );
    });
    if (type === "error") expect(await screen.findByText("Stored partial answer")).toBeTruthy();
    await act(async () => pending.resolve({ ok: true, value: session }));
    await waitFor(() => expect(screen.getAllByLabelText(s.row("read"))).toHaveLength(1));
    if (type === "error") expect(screen.getByText("Stored partial answer")).toBeTruthy();
    expect(textbox(S.sessions.message).disabled).toBe(false);
  },
);
