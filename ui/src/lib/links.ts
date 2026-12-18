import { request } from "./bridge-request";

export function openLink(url: string): Promise<void> {
  return request(() => window.loom.links.open(url));
}
