import { app, dialog, type MenuItemConstructorOptions, powerSaveBlocker } from "electron";
import type { AppStorage } from "./storage.ts";
import { strings } from "./strings/en.ts";

/** Keeps the computer awake while something works on it and the person wants that. Its screen may go dark all the same. */
export class KeepAwake {
  #isWanted: boolean;
  #isWorking = false;
  #hold: number | undefined;
  constructor(isWanted: boolean) { this.#isWanted = isWanted; }

  want(isWanted: boolean): void { this.#isWanted = isWanted; this.#settle(); }
  work(isWorking: boolean): void { this.#isWorking = isWorking; this.#settle(); }
  #settle(): void {
    const holds = this.#isWanted && this.#isWorking;
    if (holds && this.#hold === undefined) this.#hold = powerSaveBlocker.start("prevent-app-suspension");
    if (holds || this.#hold === undefined) return;
    powerSaveBlocker.stop(this.#hold);
    this.#hold = undefined;
  }
}

/** Electron can do it on these two systems. */
const canStart = process.platform === "darwin" || process.platform === "win32";
const starts = (): boolean => app.getLoginItemSettings().openAtLogin;

/** Two switches in the app's menu, both off at first. The page of the server neither sees nor changes them. */
export function dailyItems(storage: AppStorage, awake: KeepAwake): MenuItemConstructorOptions[] {
  const start: MenuItemConstructorOptions = {
    // An app that is not packed would enter Electron itself.
    label: strings.startAtSignIn, type: "checkbox", enabled: app.isPackaged, checked: app.isPackaged && starts(),
    click: (item) => {
      const isWanted = item.checked;
      app.setLoginItemSettings({ openAtLogin: isWanted });
      item.checked = starts();
      if (item.checked !== isWanted) void dialog.showMessageBox({ type: "info", message: strings.startNotChanged, detail: strings.startNotChangedHelp });
    },
  };
  return [
    ...(canStart ? [start] : []),
    { label: strings.keepAwake, type: "checkbox", checked: storage.keepsAwake(), click: ({ checked }) => { storage.saveKeepsAwake(checked); awake.want(checked); } },
  ];
}
