import { expect, it } from "vitest";
import { claudeSession } from "../src/sessions/claude-session.js";
import { geminiSession } from "../src/sessions/gemini-session.js";
import { codexSession } from "../src/sessions/codex-session.js";
import { imageInput } from "./image-fixtures.js";

const cli = {
  status: async () => ({ installed: true, signedIn: true, tokenSaved: false, ready: true }),
  resolve: async () => ({ command: "/fake/cli", env: {} }),
};
const config = { prompt: "Instructions", model: "model", cwd: "/tmp/workspace" };
const images = [imageInput(), imageInput("image/jpeg")];
it("sends Claude image blocks in order before its text block", () => {
  const adapter = claudeSession(cli);
  const result = adapter.input("Describe these", { ...config, images });
  expect(JSON.parse(result)).toEqual({
    type: "user",
    message: {
      role: "user",
      content: [
        ...images.map((image) => ({
          type: "image",
          source: { type: "base64", media_type: image.type, data: image.data },
        })),
        { type: "text", text: "Describe these" },
      ],
    },
  });
  expect(result.endsWith("\n")).toBe(true);
});
it.each([undefined, []].map((images) => ({ images })))(
  "preserves Claude text-only bytes %#",
  ({ images }) => {
    const adapter = claudeSession(cli);
    expect(adapter.input('Hello\n"there"', { ...config, images })).toBe(
      '{"type":"user","message":{"role":"user","content":"Hello\\n\\\"there\\\""}}\n',
    );
    expect(adapter.args({ ...config, images })).toEqual(adapter.args(config));
  },
);
it.each([undefined, "resume-id"])(
  "passes Gemini private paths with escaped spaces, resume %s",
  (cliSessionId) => {
    const adapter = geminiSession(cli);
    const imageDirectory = "/tmp/folder with spaces/loom-images-test";
    const imagePaths = [`${imageDirectory}/image-1.png`, `${imageDirectory}/image-2.jpg`];
    const turn = { ...config, cliSessionId, images, imageDirectory, imagePaths };
    expect(adapter.args(turn)).toEqual([
      ...adapter.args({ ...config, cliSessionId }),
      "--include-directories",
      imageDirectory,
    ]);
    expect(adapter.input("Describe", turn)).toBe(
      (cliSessionId
        ? "Describe"
        : "<agent_instructions>\nInstructions\n</agent_instructions>\n\nDescribe") +
        "\n@/tmp/folder\\ with\\ spaces/loom-images-test/image-1.png\n@/tmp/folder\\ with\\ spaces/loom-images-test/image-2.jpg",
    );
  },
);
it("preserves exact Gemini text-only args and input on new and resumed turns", () => {
  const adapter = geminiSession(cli);
  const args = [
    "--output-format",
    "stream-json",
    "--approval-mode",
    "plan",
    "--extensions",
    "none",
    "--model",
    "model",
  ];
  expect(adapter.args(config)).toEqual(args);
  expect(adapter.input("Hello", config)).toBe(
    "<agent_instructions>\nInstructions\n</agent_instructions>\n\nHello",
  );
  expect(adapter.args({ ...config, cliSessionId: "resume" })).toEqual([
    ...args,
    "--resume",
    "resume",
  ]);
  expect(
    adapter.input("Hello", { ...config, cliSessionId: "resume", images: [], imagePaths: [] }),
  ).toBe("Hello");
});
it("keeps Codex input and workspace arguments on new and resumed turns", () => {
  const adapter = codexSession(cli);
  expect(adapter.input("Hello", config)).toBe("Hello");
  expect(adapter.args(config)).toEqual([
    "exec",
    "--json",
    "--sandbox",
    "read-only",
    "-c",
    "sandbox_workspace_write.network_access=false",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-C",
    "/tmp/workspace",
    "-m",
    "model",
    "-c",
    'developer_instructions="Instructions"',
    "-",
  ]);
  expect(adapter.args({ ...config, cliSessionId: "resume" })).toEqual([
    "exec",
    "resume",
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-c",
    'sandbox_mode="read-only"',
    "-c",
    "sandbox_workspace_write.network_access=false",
    "-m",
    "model",
    "-c",
    'developer_instructions="Instructions"',
    "resume",
    "-",
  ]);
});

it("escapes POSIX paths with spaces, commas, brackets and every CLI special character", () => {
  const path = "/tmp/a folder,[draft]/image.png";
  const adapter = geminiSession(cli);
  expect(adapter.input("Describe", { ...config, cliSessionId: "resume", imagePaths: [path] })).toBe(
    "Describe\n@/tmp/a\\ folder\\,\\[draft\\]/image.png",
  );
  for (const special of " \t\n\r,;!?()[]{}'\"&|<>$*#~`\\") {
    expect(
      adapter.input("Describe", {
        ...config,
        cliSessionId: "resume",
        imagePaths: [`/tmp/a${special}b/image.png`],
      }),
    ).toBe(`Describe\n@/tmp/a\\${special}b/image.png`);
  }
});
it.each([
  ["C:\\Users\\A B\\[draft]\\image.png", "C:/Users/A\\ B/\\[draft\\]/image.png"],
  ["\\\\server\\A B\\image.png", "//server/A\\ B/image.png"],
])("normalizes Windows image path %s before escaping", (path, expected) => {
  expect(
    geminiSession(cli).input("Describe", { ...config, cliSessionId: "resume", imagePaths: [path] }),
  ).toBe(`Describe\n@${expected}`);
});
