import type { BrowserWindow, dialog } from "electron";

export interface FilePicker {
  window: BrowserWindow;
  dialog: Pick<typeof dialog, "showOpenDialog">;
}
