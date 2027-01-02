// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { initials, TopbarAvatar } from "../ui/src/topbar-avatar";

afterEach(cleanup);

it.each([
  ["Cristhian Garcia", "CG"],
  ["  ada  ", "A"],
  ["Mary Ann Smith", "MS"],
  ["", ""],
  [undefined, ""],
  ["   ", ""],
])("extracts initials from %s", (name, expected) => {
  expect(initials(name)).toBe(expected);
});

it.each([undefined, "", "   "])("renders a person icon for an empty name: %s", (name) => {
  render(createElement(TopbarAvatar, { name, active: false }));
  const link = screen.getByRole("link", { name: S.profile.open });
  expect(link.getAttribute("href")).toBe("#/profile");
  expect(link.querySelector('.avatar[aria-hidden="true"] svg')).toBeTruthy();
  expect(link.textContent).toBe("");
});

it("renders initials when a name is supplied and keeps the Profile accessible name", () => {
  render(createElement(TopbarAvatar, { name: "Cristhian Garcia", active: true }));
  const link = screen.getByRole("link", { name: S.profile.open });
  expect(link.querySelector("svg")).toBeNull();
  expect(link.querySelector('.avatar[aria-hidden="true"]')?.textContent).toBe("CG");
  expect(link.getAttribute("aria-current")).toBe("page");
});
