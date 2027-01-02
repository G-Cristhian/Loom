// @vitest-environment jsdom
/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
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
  boot.render.mockImplementation(() => {
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
  boot.createRoot.mockReturnValue({ render: boot.render });
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
  try {
    await import("../ui/src/main");
    expect(boot.createRoot).not.toHaveBeenCalled();
    pending.resolve({ ok: true, value: { theme: "dark" } });
    await waitFor(() => expect(boot.render).toHaveBeenCalledOnce());
    expect(boot.createRoot).toHaveBeenCalledWith(root);
  } finally {
    root.remove();
  }
});

const script = readFileSync("ui/public/theme-boot.js", "utf8");
it.each(["auto", "light", "dark", "bad", "", undefined])(
  "boots theme %s before IPC without consuming the route",
  (theme) => {
    const url = new URL(
      `file:///app/index.html${theme === undefined ? "" : `?theme=${theme}`}#/settings`,
    );
    document.documentElement.setAttribute("data-theme", "dark");
    runInNewContext(script, { document, location: url, URLSearchParams });
    expect(document.documentElement.getAttribute("data-theme")).toBe(
      theme === "auto" ? null : theme === "dark" ? "dark" : "light",
    );
    expect(url.hash).toBe("#/settings");
    const html = readFileSync("ui/index.html", "utf8");
    expect(html).toContain('<script src="./theme-boot.js"></script>');
    expect(html.indexOf('<script src="./theme-boot.js"></script>')).toBeLessThan(
      html.indexOf("</head>"),
    );
  },
);
