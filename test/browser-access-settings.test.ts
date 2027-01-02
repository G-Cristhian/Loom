// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BrowserAccessSettings } from "../ui/src/browser-access-settings";
import { request } from "../ui/src/lib/bridge-request";
import { S } from "../src/strings";

const text = S.browserAccess;
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function setup() {
  let status = {
    enabled: false,
    network: "local" as "local" | "lan",
    port: 1234,
    urls: ["http://localhost:1234"],
    error: "",
  };
  const api = {
    get: vi.fn(async () => ({ ok: true as const, value: status })),
    set: vi.fn(async (value: Partial<typeof status>) => ({
      ok: true as const,
      value: (status = { ...status, ...value }),
    })),
    onChanged: vi.fn((_callback: (value: typeof status) => void) => () => {}),
    createLink: vi.fn(async () => ({
      ok: true as const,
      value: { link: "http://localhost:1234/#code=secret", expiresAt: Date.now() + 600000 },
    })),
    revealPasscode: vi.fn(async () => ({ ok: true as const, value: "123456" })),
    newPasscode: vi.fn(async () => ({ ok: true as const, value: status })),
  };
  Object.defineProperty(window, "loom", { configurable: true, value: { browserAccess: api } });
  render(createElement(BrowserAccessSettings));
  return api;
}
it("enables access, changes network, reveals a passcode and confirms a new one", async () => {
  const api = setup();
  const toggle = await screen.findByRole("switch", { name: text.allow });
  expect(screen.queryByText(text.local)).toBeNull();
  fireEvent.click(toggle);
  await screen.findByText(text.local);
  expect(api.set).toHaveBeenCalledWith({ enabled: true });
  fireEvent.click(screen.getByLabelText(text.lan));
  await screen.findByText(text.warning);
  fireEvent.click(screen.getByText(text.showPasscode));
  await screen.findByText("123456");
  fireEvent.click(screen.getByText(text.hidePasscode));
  expect(screen.queryByText("123456")).toBeNull();
  fireEvent.click(screen.getByText(text.newPasscode));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(text.confirmDescription)).toBeTruthy();
  expect(api.newPasscode).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByText(text.newPasscode));
  await waitFor(() => expect(api.newPasscode).toHaveBeenCalledOnce());
});
it("shows a QR and countdown, then clears the expired link", async () => {
  const api = setup();
  fireEvent.click(await screen.findByRole("switch", { name: text.allow }));
  await screen.findByText(text.createLink);
  vi.useFakeTimers();
  fireEvent.click(screen.getByText(text.createLink));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(api.createLink).toHaveBeenCalledOnce();
  expect(screen.getByText("http://localhost:1234/#code=secret")).toBeTruthy();
  expect(screen.getByRole("img", { name: text.createLink }).querySelector("svg")).toBeTruthy();
  expect(screen.getByText(text.remaining("10:00"))).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(600000);
  });
  expect(screen.queryByRole("img", { name: text.createLink })).toBeNull();
});
it("shows a status error", async () => {
  const api = setup();
  api.get.mockResolvedValueOnce({
    ok: true,
    value: { enabled: false, network: "local", port: 1234, urls: [], error: "Cannot start" },
  });
  cleanup();
  render(createElement(BrowserAccessSettings));
  expect(await screen.findByText("Cannot start")).toBeTruthy();
  expect((screen.getByRole("switch") as HTMLInputElement).disabled).toBe(false);
});
it("maps desktop-only results to a clear message", async () => {
  await expect(request(async () => ({ ok: false, code: "desktopOnly" }))).rejects.toThrow(
    text.desktopOnly,
  );
});

it("disables the project folder field in a browser", async () => {
  const { ProjectFieldInput } = await import("../ui/src/project-field-input");
  const { projectFields } = await import("../src/projects/project");
  Object.defineProperty(window, "loom", { configurable: true, value: { isWebBrowser: true } });
  const field = projectFields("code").find((item) => item.key === "localPath")!;
  render(createElement(ProjectFieldInput, { field, value: "", onChange: () => {} }));
  expect((screen.getByLabelText(field.label) as HTMLInputElement).readOnly).toBe(true);
  expect(screen.getByText(text.desktopOnly)).toBeTruthy();
});

it("disables adding context files in a browser", async () => {
  const { ContextFileList } = await import("../ui/src/context-file-list");
  Object.defineProperty(window, "loom", {
    configurable: true,
    value: { isWebBrowser: true, contextFiles: { status: async () => ({ ok: true, value: [] }) } },
  });
  const onAdd = vi.fn();
  render(
    createElement(ContextFileList, {
      scope: "agent",
      id: "one",
      paths: [],
      onAdd,
      onRemove: async () => {},
    }),
  );
  const button = screen.getByRole("button", { name: S.contextFiles.add }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(onAdd).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.resolve();
  });
});

it("shows the desktop app message when a browser request needs it", async () => {
  const { useFormSubmit } = await import("../ui/src/lib/use-form-submit");
  function Form() {
    const { submit, error } = useFormSubmit(
      async () => {
        await request(async () => ({ ok: false, code: "desktopOnly" }));
      },
      { invalid: "invalid", storage: "storage" },
    );
    return createElement(
      "div",
      null,
      createElement("button", { onClick: () => void submit() }, "Run"),
      error && createElement("p", { role: "alert" }, error),
    );
  }
  render(createElement(Form));
  fireEvent.click(screen.getByText("Run"));
  expect((await screen.findByRole("alert")).textContent).toBe(text.desktopOnly);
});

it("clears a sign-in link on status address changes", async () => {
  const api = setup();
  fireEvent.click(await screen.findByRole("switch", { name: text.allow }));
  fireEvent.click(await screen.findByText(text.createLink));
  await screen.findByRole("img", { name: text.createLink });
  const changed = api.onChanged.mock.calls[0][0] as (value: {
    enabled: boolean;
    network: "local";
    port: number;
    urls: string[];
  }) => void;
  act(() =>
    changed({ enabled: true, network: "local", port: 1235, urls: ["http://localhost:1235"] }),
  );
  expect(screen.queryByRole("img", { name: text.createLink })).toBeNull();
  expect(screen.queryByText("http://localhost:1234/#code=secret")).toBeNull();
});
