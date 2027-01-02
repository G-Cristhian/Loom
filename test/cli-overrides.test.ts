import { expect, it, vi } from "vitest";
import * as runner from "../src/cli-runner.js";
import { claudeFixture, codexFixture } from "./cli-fixtures.js";

it("passes the override callback through both CLI factories", () => {
  const create = vi.spyOn(runner, "createCliRunner");
  const override = () => "/fake/override";
  try {
    claudeFixture(override);
    codexFixture(override);
    expect(create.mock.calls.map(([options]) => options.override)).toEqual([override, override]);
  } finally {
    create.mockRestore();
  }
});
