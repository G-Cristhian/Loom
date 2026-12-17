import type { LoomBridge } from "../../src/bridge.js";

declare global {
  interface Window {
    // Includes the typed schedules CRUD and read-only run history bridge.
    loom: LoomBridge;
  }
}
