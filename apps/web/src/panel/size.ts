/** How wide the side panel may be. The conversation always keeps enough room to read and write in. */
export const smallestPanel = 280;
const smallestConversation = 360;

export const largestPanel = (available: number): number => Math.max(smallestPanel, available - smallestConversation);
export const clampPanel = (wanted: number, available: number): number => Math.round(Math.min(largestPanel(available), Math.max(smallestPanel, wanted)));

/** The width after a key press on the divider, or null when the key does nothing. The panel is on the right, so left makes it wider. */
export function resizeByKey(key: string, width: number, available: number): number | null {
  const step = 32;
  const next = { ArrowLeft: width + step, ArrowRight: width - step, Home: largestPanel(available), End: smallestPanel }[key];
  return next === undefined ? null : clampPanel(next, available);
}
