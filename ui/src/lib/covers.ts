import type { CoverId } from "../../../src/agents/agent-covers.js";

const large = import.meta.glob<string>("../covers/*.avif", {
  eager: true,
  query: "?url",
  import: "default",
});
const small = import.meta.glob<string>("../covers/thumbs/*.avif", {
  eager: true,
  query: "?url",
  import: "default",
});

export const coverUrl = (id: CoverId): string => large[`../covers/${id}.avif`];
export const coverThumbUrl = (id: CoverId): string => small[`../covers/thumbs/${id}.avif`];
