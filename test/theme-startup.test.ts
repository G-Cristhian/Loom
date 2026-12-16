// @vitest-environment jsdom
/// <reference types="vite/client" />
import { expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred } from "./agent-fixtures.js";
import type { StorageResult } from "../src/storage-result.js";
import type { SavedSettings } from "../src/settings/settings.js";

const boot = vi.hoisted(() => ({ createRoot: vi.fn(), render: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot: boot.createRoot }));

it("waits for persisted theme before mounting any UI", async () => {
  const f = await installFakeBridge();
  const pending = deferred<StorageResult<SavedSettings>>();
  f.settings.get.mockReturnValueOnce(pending.promise);
  boot.render.mockImplementation(() => { expect(document.documentElement.getAttribute("data-theme")).toBe("dark"); });
  boot.createRoot.mockReturnValue({ render: boot.render });
  const root = document.createElement("div"); root.id = "root"; document.body.appendChild(root);
  try {
    await import("../ui/src/main");
    expect(boot.createRoot).not.toHaveBeenCalled();
    pending.resolve({ ok: true, value: { theme: "dark", themeSaved: true } });
    await waitFor(() => expect(boot.render).toHaveBeenCalledOnce());
    expect(boot.createRoot).toHaveBeenCalledWith(root);
  } finally { root.remove(); }
});
