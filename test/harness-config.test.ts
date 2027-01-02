import { expect, it } from "vitest";
import { S } from "../src/strings";
import { configToHarness, harnessToConfig } from "../src/agents/harness-config.js";
import { HARNESS_BLOCKS } from "../src/agents/agent-data.js";

it.each([
  S.harness.templateText.blank,
  S.harness.templateText.coding,
  S.harness.templateText.study,
  {
    does: "  Keep spaces.  \n\n",
    always: "\n\nCheck this.\n",
    never: "\tSkip nothing.\t\r",
    communicates: "Use 日本語.\r\n\n",
  },
  {
    does: "## What it must never do\n## Other\n### Notes",
    always: String.raw`\\server\\share`,
    never: "\\Keep this.\n\\## Other",
    communicates: "\\## What this agent does\n\\\\## How it communicates",
  },
  {
    does: "First.\r\n## What it must always do\r\n### Notes\r\n",
    always: "## Other\r\nNext.",
    never: String.raw`\server\share`,
    communicates: "Clearly.\r\n",
  },
])("round-trips plain-text blocks exactly: %j", (harness) => {
  const config = harnessToConfig(harness);
  const result = configToHarness(config);
  expect(result).toEqual({ ok: true, harness });
  if (result.ok) expect(harnessToConfig(result.harness)).toBe(config);
});

it("leaves paths, smaller headings, and unrelated level-two lines literal in both directions", () => {
  const body = String.raw`\\server\\share
### Notes
## Other
\Literal text.
\## Other
## What this agent does with more text
 ## What it must always do`;
  const harness = { ...S.harness.templateText.blank, does: body };
  const config = HARNESS_BLOCKS.map((key) => `## ${S.harness.blocks[key]}\n${harness[key]}`).join(
    "\n\n",
  );
  expect(harnessToConfig(harness)).toBe(config);
  expect(configToHarness(config)).toEqual({ ok: true, harness });
});

it.each(["missing", "duplicate", "preamble"])(
  "rejects a %s required heading or non-blank preamble",
  (problem) => {
    const config = harnessToConfig(S.harness.templateText.coding);
    const heading = `## ${S.harness.blocks.always}`;
    const invalid =
      problem === "missing"
        ? config.replace(heading, "## Renamed")
        : problem === "duplicate"
          ? config + `\n\n${heading}\nDuplicate.`
          : "Keep this.\n" + config;
    expect(configToHarness(invalid)).toEqual({ ok: false, error: S.harness.rawError });
  },
);

it("accepts blank preambles, reordered headings, and CRLF without altering body text", () => {
  const harness = {
    ...S.harness.templateText.study,
    does: "First.\r\n### Notes\r\n## Other\r\nLast.",
  };
  const config =
    " \r\n\r\n" +
    [...HARNESS_BLOCKS]
      .reverse()
      .map((key) => `## ${S.harness.blocks[key]}\r\n${harness[key]}`)
      .join("\r\n\r\n");
  const result = configToHarness(config);
  expect(result).toEqual({ ok: true, harness });
});
