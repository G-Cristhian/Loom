import { expect, it } from "vitest";
import { BACKENDS, supportsImages, type BackendId } from "../src/agents/agent-data.js";
import { sessionInput, normalizeMessage, normalizeSession } from "../src/sessions/session.js";
import {
  attachmentFile,
  detectImageType,
  imageBytes,
  IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_BYTES,
  type ImageType,
} from "../src/sessions/session-images.js";
import { decodeImages } from "../src/session-image-files.js";
import { imageInput, imageSignatures } from "./image-fixtures.js";

for (const backend of Object.keys(BACKENDS) as BackendId[]) {
  it.each([...BACKENDS[backend].models.map((model) => model.id), "unknown-model"])(
    `${backend} image support for %s`,
    (model) => {
      expect(supportsImages(backend, model)).toBe(backend === "claude" || backend === "gemini");
    },
  );
}
const input = { agentId: "ada", text: "Describe this" };
const createdAt = "2026-01-01T00:00:00.000Z";
const message = { id: "message-id", role: "user", text: "Hello", createdAt };
const attachment = { file: "message-id-1.png", name: "picture.png", type: "image/png", bytes: 8 };

it.each(Object.keys(imageSignatures) as ImageType[])(
  "detects %s from bytes and refuses a false claimed type",
  (type) => {
    const image = imageInput(type);
    expect(detectImageType(Buffer.from(image.data, "base64"))).toBe(type);
    expect(decodeImages([image])[0]).toMatchObject({
      type,
      bytes: Buffer.from(imageSignatures[type]),
    });
    expect(() =>
      decodeImages([{ ...image, type: type === "image/png" ? "image/jpeg" : "image/png" }]),
    ).toThrow("invalid");
    expect(
      normalizeMessage({
        ...message,
        attachments: [{ ...attachment, file: `message-id-1.${IMAGE_EXTENSIONS[type]}`, type }],
      }),
    ).toMatchObject({ attachments: [{ type }] });
  },
);
it("recognizes GIF87a as well as GIF89a", () => {
  expect(detectImageType(new Uint8Array([71, 73, 70, 56, 55, 97]))).toBe("image/gif");
});
it.each(
  [
    [],
    [137, 80, 78, 71],
    [255, 216],
    [71, 73, 70, 56, 56, 97],
    [82, 73, 70, 70, 0, 0, 0, 0, 65, 86, 73, 32],
    [0, 0, 0, 0, 0, 0, 0, 0, 87, 69, 66, 80],
  ].map((bytes) => ({ bytes })),
)("refuses unknown or truncated signature %#", ({ bytes }) => {
  expect(detectImageType(new Uint8Array(bytes))).toBeUndefined();
  expect(() =>
    decodeImages([{ ...imageInput(), data: Buffer.from(bytes).toString("base64") }]),
  ).toThrow("invalid");
});
it.each([
  "",
  "A",
  "AAA",
  "AA=A",
  "A===",
  "====",
  "YW Jj",
  "YWJj\n",
  "_w==",
  "AA==\n",
  "AAA\n",
  "iVBORw0KGgo\n",
  "AB==",
  "AAB=",
  "data:image/png;base64,AAAA",
  12,
  null,
])("refuses bad base64 %#", (data) => {
  expect(() => sessionInput({ ...input, images: [{ ...imageInput(), data }] })).toThrow("invalid");
});
it("accepts canonical base64 at each padding length", () => {
  for (const size of [9, 10, 11])
    expect(sessionInput({ ...input, images: [imageInput("image/png", size)] }).images).toHaveLength(
      1,
    );
});
it("enforces count, individual and total limits including exact boundaries", () => {
  expect(MAX_IMAGE_BYTES).toBe(3_932_160);
  expect(MAX_IMAGES_BYTES).toBe(12 * 1024 * 1024);
  const image = imageInput();
  expect(sessionInput({ ...input, images: Array(4).fill(image) }).images).toHaveLength(4);
  expect(() => sessionInput({ ...input, images: Array(5).fill(image) })).toThrow("invalid");
  const full = imageInput("image/png", MAX_IMAGE_BYTES);
  expect(sessionInput({ ...input, images: [full, full, full] }).images).toHaveLength(3);
  const remaining = MAX_IMAGES_BYTES - MAX_IMAGE_BYTES * 3;
  expect(
    sessionInput({ ...input, images: [full, full, full, imageInput("image/png", remaining)] })
      .images,
  ).toHaveLength(4);
  expect(() =>
    sessionInput({ ...input, images: [full, full, full, imageInput("image/png", remaining + 1)] }),
  ).toThrow("invalid");
  expect(() =>
    sessionInput({ ...input, images: [imageInput("image/png", MAX_IMAGE_BYTES + 1)] }),
  ).toThrow("invalid");
});
it.each(
  [
    null,
    {},
    "image",
    [null],
    [{ ...imageInput(), type: "image/svg+xml" }],
    [{ ...imageInput(), name: null }],
  ].map((images) => ({ images })),
)("refuses malformed image inputs %#", ({ images }) => {
  expect(() => sessionInput({ ...input, images })).toThrow("invalid");
});
it("sanitizes original names and bounds them to 120 characters", () => {
  expect(
    sessionInput({ ...input, images: [{ ...imageInput(), name: "a/\u0000\\\u202eb.png" }] })
      .images?.[0].name,
  ).toBe("a    b.png");
  expect(
    sessionInput({ ...input, images: [{ ...imageInput(), name: "x".repeat(200) }] }).images?.[0]
      .name,
  ).toHaveLength(120);
});
it.each([
  "../message-id-1.png",
  "/message-id-1.png",
  "folder/message-id-1.png",
  "folder\\message-id-1.png",
  "message-id-0.png",
  "message-id-5.png",
  "message-id-1.jpeg",
  "message-id-1.png/extra",
  "message-id-1.png\n",
  "message-id-1.svg",
  "a--b-1.png",
  "UPPER-1.png",
])("refuses unsafe attachment file %j", (file) => {
  expect(() => attachmentFile(file)).toThrow("invalid");
});
it.each(
  [
    null,
    {},
    [null],
    [{ ...attachment, file: "other-id-1.png" }],
    [{ ...attachment, type: "image/jpeg" }],
    [{ ...attachment, name: "bad/name" }],
    [{ ...attachment, name: "x".repeat(121) }],
    [{ ...attachment, bytes: 0 }],
    [{ ...attachment, bytes: 1.5 }],
    [{ ...attachment, bytes: MAX_IMAGE_BYTES + 1 }],
    [attachment, attachment],
  ].map((attachments) => ({ attachments })),
)("refuses malformed attachment metadata %#", ({ attachments }) => {
  expect(() => normalizeMessage({ ...message, attachments })).toThrow("invalid");
});
it("rejects attachment metadata on other roles and applies aggregate limits", () => {
  for (const role of ["agent", "notice", "tool"])
    expect(() => normalizeMessage({ ...message, role, attachments: [] })).toThrow("invalid");
  const attachments = Array.from({ length: 4 }, (_, i) => ({
    ...attachment,
    bytes: MAX_IMAGE_BYTES,
    file: `message-id-${i + 1}.png`,
  }));
  expect(() => normalizeMessage({ ...message, attachments })).toThrow("invalid");
  expect(normalizeMessage({ ...message, attachments: attachments.slice(0, 3) })).toMatchObject({
    attachments: attachments.slice(0, 3),
  });
});
it("loads old sessions and inputs without adding image fields", () => {
  expect(sessionInput(input)).toEqual(input);
  const session = {
    id: "session-id",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Hello",
    createdAt,
    updatedAt: createdAt,
    messages: [message],
  };
  expect(normalizeSession(session)).toEqual(session);
  expect(() =>
    normalizeSession({ ...session, messages: [{ ...message, attachments: null }] }),
  ).toThrow("invalid");
});

it.each([8, 9, 10])("computes decoded byte sizes with padding for %s bytes", (size) => {
  expect(imageBytes(imageInput("image/png", size).data)).toBe(size);
});
