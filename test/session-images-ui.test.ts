// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Composer, SessionChat } from "../ui/src/sessions/session-chat";
import { SessionLauncher } from "../ui/src/sessions/session-launcher";
import { App } from "../ui/src/App";
import { sessionPath } from "../ui/src/lib/hash-router";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_BYTES,
  type SessionImageInput,
} from "../src/sessions/session-images.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent, identity } from "./agent-fixtures.js";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";
import { imageInput, imageSignatures } from "./image-fixtures.js";

const s = S.sessions.images;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
function file(name = "picture.png", size = 8, type = "image/png") {
  const bytes = new Uint8Array(size);
  bytes.set(imageSignatures["image/png"].slice(0, size));
  return new File([bytes], name, { type });
}
function composer() {
  const onSend = vi
    .fn<(text: string, images?: SessionImageInput[]) => Promise<boolean>>()
    .mockResolvedValue(true);
  const props = { disabled: false, imagesSupported: true, onSend };
  return {
    ...render(createElement(Composer, props)),
    props,
    onSend,
    user: userEvent.setup({ applyAccept: false }),
  };
}
it("opens the picker, shows thumbnails, and moves focus on removal", async () => {
  const f = composer();
  expect(fileInput().accept).toBe("image/png,image/jpeg,image/webp,image/gif");
  expect(fileInput().multiple).toBe(true);
  expect(fileInput().hidden).toBe(true);
  const click = vi.spyOn(fileInput(), "click");
  await f.user.click(button(s.attach));
  expect(click).toHaveBeenCalledOnce();
  await f.user.upload(fileInput(), [
    file("one.png"),
    file("two.png"),
    file("three.png"),
    file("four.png"),
  ]);
  expect((await screen.findByAltText("one.png")).getAttribute("src")).toBe(
    `data:image/png;base64,${imageInput().data}`,
  );
  await screen.findByAltText("four.png");
  await f.user.click(button(s.remove("one.png")));
  expect(screen.queryByAltText("one.png")).toBeNull();
  expect(document.activeElement).toBe(button(s.remove("two.png")));
  await f.user.click(button(s.remove("four.png")));
  expect(document.activeElement).toBe(button(s.remove("three.png")));
  await f.user.click(button(s.remove("two.png")));
  expect(document.activeElement).toBe(button(s.remove("three.png")));
  await f.user.click(button(s.remove("three.png")));
  expect(document.activeElement).toBe(button(s.attach));
  expect(screen.queryAllByRole("img")).toHaveLength(0);
  await f.user.upload(fileInput(), file("two.png"));
  expect(await screen.findByAltText("two.png")).toBeTruthy();
});
it.each([
  {
    name: "type",
    invalid: () => new File(["not an image"], "bad.svg", { type: "image/png" }),
    error: s.wrongType("bad.svg"),
  },
  { name: "size", invalid: () => file("large.png", MAX_IMAGE_BYTES + 1), error: s.tooLarge },
])("reports the $name error politely and still adds valid files", async ({ invalid, error }) => {
  const f = composer();
  await f.user.upload(fileInput(), [invalid(), file()]);
  expect(await screen.findByAltText("picture.png")).toBeTruthy();
  expect(within(screen.getByRole("status", { name: "" })).getByText(error)).toBeTruthy();
  expect(screen.getByRole("status", { name: "" }).getAttribute("aria-live")).toBe("polite");
  expect(screen.getAllByRole("img")).toHaveLength(1);
});
it("keeps an error visible when every selected file is invalid", async () => {
  const f = composer();
  await f.user.upload(fileInput(), new File(["not an image"], "bad.svg", { type: "image/png" }));
  expect(await screen.findByText(s.wrongType("bad.svg"))).toBeTruthy();
});
it("enforces four images across selections and still accepts earlier valid files", async () => {
  const f = composer();
  await f.user.upload(fileInput(), [file("1.png"), file("2.png")]);
  await screen.findByAltText("2.png");
  await f.user.upload(fileInput(), [file("3.png"), file("4.png"), file("5.png")]);
  expect(await screen.findByText(s.tooMany)).toBeTruthy();
  expect(screen.getAllByRole("img")).toHaveLength(4);
});
it("enforces 12 MiB total while accepting exactly 12 MiB", async () => {
  const f = composer();
  await f.user.upload(fileInput(), [
    file("1.png", MAX_IMAGE_BYTES),
    file("2.png", MAX_IMAGE_BYTES),
    file("3.png", MAX_IMAGE_BYTES),
    file("4.png", MAX_IMAGES_BYTES - MAX_IMAGE_BYTES * 3 + 1),
  ]);
  expect(await screen.findByText(s.totalTooLarge)).toBeTruthy();
  expect(screen.getAllByRole("img")).toHaveLength(3);
  await f.user.upload(fileInput(), file("4.png", MAX_IMAGES_BYTES - MAX_IMAGE_BYTES * 3));
  await screen.findByAltText("4.png");
  expect(screen.getAllByRole("img")).toHaveLength(4);
  expect(screen.queryByText(s.totalTooLarge)).toBeNull();
});
it.each([true, false])("passes images on send and clears only on success (%s)", async (success) => {
  const f = composer();
  f.onSend.mockResolvedValue(success);
  await f.user.type(textbox(S.sessions.message), "Describe");
  await f.user.upload(fileInput(), file());
  await screen.findByAltText("picture.png");
  await f.user.click(button(S.sessions.send));
  expect(f.onSend).toHaveBeenCalledExactlyOnceWith("Describe", [imageInput()]);
  expect(textbox(S.sessions.message).value).toBe(success ? "" : "Describe");
  expect(screen.queryAllByRole("img")).toHaveLength(success ? 0 : 1);
});
it("locks selection, removal and send while a send is pending", async () => {
  const f = composer();
  const pending = deferred<boolean>();
  f.onSend.mockReturnValue(pending.promise);
  await f.user.type(textbox(S.sessions.message), "Describe");
  await f.user.upload(fileInput(), file());
  await screen.findByAltText("picture.png");
  await f.user.click(button(S.sessions.send));
  expect(button(s.attach).disabled).toBe(true);
  expect(button(s.remove("picture.png")).disabled).toBe(true);
  expect(button(S.sessions.send).disabled).toBe(true);
  await act(async () => pending.resolve(false));
  expect(button(s.attach).disabled).toBe(false);
  expect(screen.getByAltText("picture.png")).toBeTruthy();
});
it("disables sending until FileReader finishes", async () => {
  const f = composer();
  let reader: FileReader | undefined;
  const original = FileReader.prototype.readAsDataURL;
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
    reader = this;
  });
  await f.user.type(textbox(S.sessions.message), "Describe");
  const chosen = file();
  await f.user.upload(fileInput(), chosen);
  expect(button(S.sessions.send).disabled).toBe(true);
  expect(button(s.attach).disabled).toBe(true);
  act(() => original.call(reader!, chosen));
  await screen.findByAltText("picture.png");
  await waitFor(() => expect(button(S.sessions.send).disabled).toBe(false));
});
it("reports a read failure and accepts the next file", async () => {
  const f = composer();
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementationOnce(function (
    this: FileReader,
  ) {
    this.dispatchEvent(new ProgressEvent("error"));
  });
  await f.user.upload(fileInput(), [file("broken.png"), file()]);
  expect(await screen.findByText(s.readError)).toBeTruthy();
  expect(screen.getAllByRole("img")).toHaveLength(1);
});
it.each([true, false])(
  "follows launcher agent changes and clears images only on send success (%s)",
  async (success) => {
    const agents = [
      savedAgent(),
      savedAgent({
        id: "codex",
        identity: identity({ name: "Codex", role: "", color: "blue" }),
        backend: { id: "codex", model: "unknown" },
      }),
    ];
    const onSend = vi.fn(async () => success);
    render(
      createElement(SessionLauncher, {
        agents,
        projects: [],
        templates: [],
        loading: false,
        resourcesError: false,
        sending: false,
        onSend,
      }),
    );
    const user = userEvent.setup();
    await user.selectOptions(select(S.sessions.agent), "ada");
    await user.type(textbox(S.sessions.message), "Describe");
    await user.upload(fileInput(), file());
    await screen.findByAltText("picture.png");
    await user.selectOptions(select(S.sessions.agent), "codex");
    expect(button(s.attach).disabled).toBe(true);
    expect(button(S.sessions.send).disabled).toBe(true);
    const hint = screen.getByText(s.hint);
    expect(button(s.attach).getAttribute("aria-describedby")).toBe(hint.id);
    expect(button(S.sessions.send).getAttribute("aria-describedby")).toBe(hint.id);
    expect(screen.getByAltText("picture.png")).toBeTruthy();
    expect(button(s.remove("picture.png")).disabled).toBe(false);
    await user.selectOptions(select(S.sessions.agent), "ada");
    expect(button(S.sessions.send).disabled).toBe(false);
    expect(screen.queryByText(s.hint)).toBeNull();
    await user.click(button(S.sessions.send));
    expect(onSend).toHaveBeenCalledExactlyOnceWith({
      agentId: "ada",
      text: "Describe",
      images: [imageInput()],
    });
    expect(screen.queryAllByRole("img")).toHaveLength(success ? 0 : 1);
    expect(textbox(S.sessions.message).value).toBe(success ? "" : "Describe");
  },
);
it("allows a text-only send after removing images from a Codex draft", async () => {
  const f = composer();
  await f.user.type(textbox(S.sessions.message), "Describe");
  await f.user.upload(fileInput(), file());
  await screen.findByAltText("picture.png");
  f.rerender(createElement(Composer, { ...f.props, imagesSupported: false }));
  await f.user.click(button(s.remove("picture.png")));
  expect(button(S.sessions.send).disabled).toBe(false);
  expect(document.activeElement).toBe(textbox(S.sessions.message));
  await f.user.click(button(S.sessions.send));
  expect(f.onSend).toHaveBeenCalledExactlyOnceWith("Describe");
});
it("disables Attach and removal while a chat reply is streaming", async () => {
  const f = composer();
  await f.user.upload(fileInput(), file());
  await screen.findByAltText("picture.png");
  f.rerender(createElement(Composer, { ...f.props, disabled: true }));
  expect(button(s.attach).disabled).toBe(true);
  expect(fileInput().disabled).toBe(true);
  expect(button(s.remove("picture.png")).disabled).toBe(true);
  cleanup();
  const createdAt = "2026-01-01T00:00:00.000Z";
  render(
    createElement(SessionChat, {
      session: {
        id: "session",
        agentId: "ada",
        agentName: "Ada",
        agentBackend: "claude",
        title: "Chat",
        createdAt,
        updatedAt: createdAt,
        messages: [],
      },
      agent: savedAgent(),
      agentsReady: true,
      sending: false,
      turn: { running: true, text: "Reply" },
      onSend: async () => true,
      error: false,
    }),
  );
  expect(button(s.attach).disabled).toBe(true);
});
it("renders saved thumbnails above text and opens a larger dialog with Close", async () => {
  const f = await installFakeBridge([savedAgent()]);
  const session = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Describe",
    images: [imageInput()],
  });
  render(
    createElement(SessionChat, {
      session,
      agent: savedAgent(),
      agentsReady: true,
      sending: false,
      onSend: async () => true,
      error: false,
    }),
  );
  const thumbnail = await screen.findByRole("button", { name: s.view("picture.png") });
  expect(f.sessions.attachment).toHaveBeenCalledExactlyOnceWith(
    session.id,
    `${session.messages[0].id}-1.png`,
  );
  expect(
    thumbnail.compareDocumentPosition(within(screen.getByRole("log")).getByText("Describe")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByAltText("picture.png").classList.contains("max-h-24")).toBe(true);
  const user = userEvent.setup();
  await user.click(thumbnail);
  const dialog = await screen.findByRole("dialog", { name: "picture.png" });
  expect(within(dialog).getByAltText("picture.png").classList.contains("max-h-[75vh]")).toBe(true);
  await user.click(within(dialog).getByRole("button", { name: S.common.close }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(thumbnail);
  await user.click(thumbnail);
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(thumbnail);
});
it.each(["success", "failure", "unsupported"])(
  "passes images through SessionsScreen and handles %s",
  async (outcome) => {
    const f = await installFakeBridge([savedAgent()]);
    const session = await f.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "Earlier",
    });
    f.sessions.send.mockResolvedValueOnce(
      outcome === "success"
        ? { ok: true, value: { sessionId: session.id } }
        : { ok: false, code: outcome === "unsupported" ? "imagesUnsupported" : "storage" },
    );
    history.replaceState(null, "", sessionPath(session.id));
    render(createElement(App));
    await screen.findByRole("heading", { name: "Earlier" });
    const user = userEvent.setup();
    await user.type(textbox(S.sessions.message), "Describe");
    await user.upload(fileInput(), file());
    await screen.findByAltText("picture.png");
    await user.click(button(S.sessions.send));
    expect(f.sessions.send).toHaveBeenCalledExactlyOnceWith(session.id, {
      agentId: "ada",
      text: "Describe",
      images: [imageInput()],
    });
    if (outcome !== "success")
      expect(
        await screen.findByText(
          outcome === "unsupported" ? s.unsupported : S.sessions.errors.failed,
        ),
      ).toBeTruthy();
    await waitFor(() =>
      expect(textbox(S.sessions.message).value).toBe(outcome === "success" ? "" : "Describe"),
    );
    expect(screen.queryAllByAltText("picture.png")).toHaveLength(outcome === "success" ? 0 : 1);
  },
);

it.each([
  ["image/png", "renamed.txt", "text/plain"],
  ["image/jpeg", "renamed.webp", ""],
  ["image/webp", "renamed.jpg", "image/jpeg"],
  ["image/gif", "renamed.png", "image/png"],
] as const)("identifies %s by its magic bytes before sending", async (type, name, claimedType) => {
  const f = composer();
  await f.user.type(textbox(S.sessions.message), "Describe");
  await f.user.upload(
    fileInput(),
    new File([new Uint8Array(imageSignatures[type])], name, { type: claimedType }),
  );
  expect((await screen.findByAltText(name)).getAttribute("src")).toBe(
    `data:${type};base64,${imageInput(type).data}`,
  );
  await f.user.click(button(S.sessions.send));
  expect(f.onSend).toHaveBeenCalledExactlyOnceWith("Describe", [{ ...imageInput(type), name }]);
});
it("never sends a non-image labelled as an image", async () => {
  const f = composer();
  await f.user.type(textbox(S.sessions.message), "Describe");
  await f.user.upload(fileInput(), new File(["not an image"], "fake.png", { type: "image/png" }));
  expect(await screen.findByText(s.wrongType("fake.png"))).toBeTruthy();
  expect(screen.queryAllByRole("img")).toHaveLength(0);
  await f.user.click(button(S.sessions.send));
  expect(f.onSend).toHaveBeenCalledExactlyOnceWith("Describe");
});
it("gives duplicate names distinct remove labels", async () => {
  const f = composer();
  await f.user.upload(fileInput(), [file(), file()]);
  await screen.findByRole("button", { name: s.remove("picture.png", 2) });
  expect(button(s.remove("picture.png", 1))).toBeTruthy();
  await f.user.click(button(s.remove("picture.png", 2)));
  expect(screen.getAllByRole("img")).toHaveLength(1);
  expect(document.activeElement).toBe(button(s.remove("picture.png")));
});
it("reinserts repeated errors for announcement and clears them when removing any image", async () => {
  const f = composer();
  const invalid = () => new File(["not an image"], "fake.png", { type: "image/png" });
  await f.user.upload(fileInput(), [file("one.png"), file("two.png"), invalid()]);
  const first = await screen.findByText(s.wrongType("fake.png"));
  const status = screen.getByRole("status", { name: "" });
  await f.user.upload(fileInput(), invalid());
  await waitFor(() => expect(screen.getByText(s.wrongType("fake.png"))).not.toBe(first));
  expect(screen.getByRole("status", { name: "" })).toBe(status);
  await f.user.click(button(s.remove("one.png")));
  expect(status.textContent).toBe("");
  expect(screen.getByAltText("two.png")).toBeTruthy();
});
it("shows a loading state and names a thumbnail that fails to load", async () => {
  const f = await installFakeBridge([savedAgent()]);
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.attachment>>>();
  f.sessions.attachment.mockReturnValueOnce(pending.promise);
  const session = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Describe",
    images: [imageInput()],
  });
  render(
    createElement(SessionChat, {
      session,
      agent: savedAgent(),
      agentsReady: true,
      sending: false,
      onSend: async () => true,
      error: false,
    }),
  );
  expect(screen.getByText(s.loading)).toBeTruthy();
  await act(async () => pending.resolve({ ok: false, code: "invalid" }));
  expect(await screen.findByText(s.loadError("picture.png"))).toBeTruthy();
  expect(screen.queryByText(s.loading)).toBeNull();
});
