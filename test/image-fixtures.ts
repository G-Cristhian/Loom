import type { ImageType } from "../src/sessions/session-images.js";

export const imageSignatures = {
  "image/png": [137, 80, 78, 71, 13, 10, 26, 10],
  "image/jpeg": [255, 216, 255, 224],
  "image/webp": [82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80],
  "image/gif": [71, 73, 70, 56, 57, 97],
} satisfies Record<ImageType, number[]>;
export function imageInput(type: ImageType = "image/png", size = imageSignatures[type].length) {
  const bytes = Buffer.alloc(size);
  bytes.set(imageSignatures[type]);
  return { name: "picture.png", type, data: bytes.toString("base64") };
}
