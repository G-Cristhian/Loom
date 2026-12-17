import type { LoomBridge } from "../../src/bridge.js";

declare global {
  interface Window {
    loom: LoomBridge;
  }
}
