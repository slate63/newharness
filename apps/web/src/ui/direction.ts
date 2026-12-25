/** Whether the page is written from right to left. Asked when something is placed or moved, because the direction can change while the page is open. */
export const isRightToLeft = (): boolean => document.documentElement.dir === "rtl";
