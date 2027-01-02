// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import type { Profile, SavedProfile } from "../src/profile/profile.js";
import type { SavedProject } from "../src/projects/project.js";
import type { StorageResult } from "../src/storage-result.js";
import { SessionLauncher } from "../ui/src/sessions/session-launcher";
import { App } from "../ui/src/App";
import { NEW_SESSION_ROUTE, newSessionPath } from "../ui/src/lib/hash-router";
import { deferred, savedAgent, unsupportedAgent, identity } from "./agent-fixtures.js";
import { installFakeBridge, select, textbox, button } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  location.hash = "";
  localStorage.clear();
});
const project: SavedProject = {
  id: "app",
  name: "App",
  type: "code",
  agents: [],
  contextFiles: [],
  additionalContext: "",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const second = savedAgent({
  id: "grace",
  identity: identity({ name: "Grace", role: "", color: "green" }),
});
const unsupported = unsupportedAgent();
function fixture(profile?: Profile, loading = false) {
  const props = {
    profile,
    agents: [savedAgent(), second, unsupported],
    projects: [project],
    templates: [],
    loading,
    resourcesError: false,
    sending: false,
    onSend: vi.fn(async () => true),
  };
  return { props, ...render(createElement(SessionLauncher, props)), user: userEvent.setup() };
}

it("starts on saved defaults, lets the user change them and sends the chosen values", async () => {
  const f = fixture({ defaultAgentId: "ada", defaultProjectId: "app" });
  expect(select(S.sessions.agent).value).toBe("ada");
  expect(select(S.sessions.project).value).toBe("app");
  await f.user.selectOptions(select(S.sessions.agent), "grace");
  await f.user.selectOptions(select(S.sessions.project), "");
  await f.user.type(textbox(S.sessions.message), "Hello");
  await f.user.click(button(S.sessions.send));
  expect(f.props.onSend).toHaveBeenCalledExactlyOnceWith({ agentId: "grace", text: "Hello" });
});

it.each(["deleted", "api"])("ignores the %s agent default and a deleted project", (id) => {
  fixture({ defaultAgentId: id, defaultProjectId: "deleted" });
  expect(select(S.sessions.agent).value).toBe("");
  expect(select(S.sessions.project).value).toBe("");
});

it("waits for resource loading and applies defaults only once", () => {
  const profile = { defaultAgentId: "ada", defaultProjectId: "app" };
  const f = fixture(profile, true);
  f.rerender(createElement(SessionLauncher, { ...f.props, agents: [], projects: [] }));
  expect(screen.queryByRole("combobox")).toBeNull();
  f.rerender(createElement(SessionLauncher, { ...f.props, loading: false }));
  expect(select(S.sessions.agent).value).toBe("ada");
  expect(select(S.sessions.project).value).toBe("app");
  f.rerender(
    createElement(SessionLauncher, {
      ...f.props,
      loading: false,
      profile: { defaultAgentId: "grace" },
    }),
  );
  expect(select(S.sessions.agent).value).toBe("ada");
  expect(select(S.sessions.project).value).toBe("app");
});

it.each(["neither", "agent", "project", "both"])(
  "applies a late profile only to untouched pickers when %s was changed",
  async (touched) => {
    const f = fixture();
    if (touched === "agent" || touched === "both") {
      await f.user.selectOptions(select(S.sessions.agent), "grace");
      await f.user.selectOptions(select(S.sessions.agent), "");
    }
    if (touched === "project" || touched === "both") {
      await f.user.selectOptions(select(S.sessions.project), "app");
      await f.user.selectOptions(select(S.sessions.project), "");
    }
    f.rerender(
      createElement(SessionLauncher, {
        ...f.props,
        profile: { defaultAgentId: "ada", defaultProjectId: "app" },
      }),
    );
    expect(select(S.sessions.agent).value).toBe(
      touched === "agent" || touched === "both" ? "" : "ada",
    );
    expect(select(S.sessions.project).value).toBe(
      touched === "project" || touched === "both" ? "" : "app",
    );
  },
);

it("prefers the agent or project of the start link over the profile defaults", async () => {
  const f = await installFakeBridge(
    [savedAgent(), second],
    [
      { name: "App", type: "code" },
      { name: "Other", type: "code" },
    ],
  );
  f.profile.get.mockResolvedValue({
    ok: true,
    value: { defaultAgentId: "ada", defaultProjectId: "app" },
  });
  location.hash = newSessionPath("agent", "grace");
  render(createElement(App));
  await waitFor(() => expect(select(S.sessions.agent).value).toBe("grace"));
  expect(select(S.sessions.project).value).toBe("app");
  act(() => {
    location.hash = newSessionPath("project", "other");
  });
  await waitFor(() => expect(select(S.sessions.project).value).toBe("other"));
  expect(select(S.sessions.agent).value).toBe("ada");
  act(() => {
    location.hash = NEW_SESSION_ROUTE;
  });
  await waitFor(() => expect(select(S.sessions.project).value).toBe("app"));
});

it("applies the profile loaded by App after the launcher mounts", async () => {
  const f = await installFakeBridge([savedAgent()], [{ name: "App", type: "code" }]);
  const pending = deferred<StorageResult<SavedProfile>>();
  f.profile.get.mockReturnValueOnce(pending.promise);
  location.hash = "#/sessions/new";
  render(createElement(App));
  await screen.findByRole("combobox", { name: S.sessions.agent });
  expect(select(S.sessions.agent).value).toBe("");
  await act(async () =>
    pending.resolve({ ok: true, value: { defaultAgentId: "ada", defaultProjectId: "app" } }),
  );
  await waitFor(() => expect(select(S.sessions.agent).value).toBe("ada"));
  expect(select(S.sessions.project).value).toBe("app");
});
