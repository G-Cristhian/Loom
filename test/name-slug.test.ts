import { expect, it } from "vitest";
import { nameSlug, validSlugId } from "../src/text-validation.js";

it.each([
  ["New", "new-project"],
  [" new! ", "new-project"],
  ["New app", "new-app"],
  ["Renew", "renew"],
  ["!!!", "project"],
])("never gives an item the id of the create page: %s", (name, slug) => {
  expect(nameSlug(name, "project")).toBe(slug);
  expect(validSlugId(slug)).toBe(true);
});
