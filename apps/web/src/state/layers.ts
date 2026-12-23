/**
 * What lies over a screen on a phone: the menu, the side panel, a dialog. Each adds one step to the browser's history, so that Back closes it
 * instead of leaving the screen. The address stays the same; how many steps lie on it is kept in the state of the history's entry.
 */
type Layer = { close: () => void };

/** The one opened last is on top. */
let open: Layer[] = [];
/** The same width as in the style sheets. On a wider window the menu and the panel cover nothing, and Back is only for addresses. */
const narrowWidth = "(max-width: 800px)";
let narrow: MediaQueryList | null = null;
/** How many steps lie on the address where the page is now. */
let steps = 0;
let address = "";
/** Set while the browser is on its way to an entry that this module sent it to. */
let travelling: ReturnType<typeof setTimeout> | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let waiting: (() => void)[] = [];
/** The browser says when it has arrived. If it never does, layers must not wait for it for ever. */
const longestTravel = 1_000;

const wanted = (): number => (narrow?.matches ? open.length : 0);

/**
 * Writes into the entry how many steps lie on it. Only where some do: a browser that is told to go elsewhere in the very moment of writing can
 * come back to the address before.
 */
const mark = (): void => { history.replaceState({ layers: steps }, ""); };

/** Reads where the page is now. False for an entry on which nothing lay so far, such as one that a link has just made. */
function look(): boolean {
  const state: unknown = history.state;
  const known = typeof state === "object" && state !== null && "layers" in state && typeof state.layers === "number" ? state.layers : null;
  // A link to the same address takes the place of the entry, so the steps below it are still there.
  steps = known ?? (location.href === address ? steps : 0);
  address = location.href;
  if (known === null && steps > 0) mark();
  return known !== null;
}

/** Gives the history as many steps as there are layers. */
function match(): void {
  clearTimeout(soon);
  if (!narrow || travelling !== undefined) return;
  if (!look() && steps < wanted()) mark();
  while (steps < wanted()) history.pushState({ layers: ++steps }, "");
  if (steps === wanted()) return;
  travelling = setTimeout(arrive, longestTravel);
  history.go(wanted() - steps);
}
/** One layer often takes the place of another, and a link closes the layer it is in. Only what is left after that counts. */
function matchSoon(): void {
  clearTimeout(soon);
  soon = setTimeout(match);
}

function arrive(): void {
  clearTimeout(travelling);
  travelling = undefined;
  match();
  const next = waiting;
  waiting = [];
  for (const run of next) run();
}

function moved(): void {
  const wasThere = look();
  if (!wasThere) return matchSoon();
  if (travelling !== undefined) return arrive();
  if (steps < wanted()) open.at(-1)?.close();
  // A layer that did not close, because it asks something first, gets its step again. Steps without a layer are passed over.
  matchSoon();
}

/** From here on Back closes layers. */
export function followBack(): void {
  narrow = matchMedia(narrowWidth);
  narrow.addEventListener("change", matchSoon);
  addEventListener("popstate", moved);
  match();
}

/** Puts a layer on top. `close` is called when the person goes back. What it returns says that the layer was closed, in whatever way. */
export function openLayer(close: () => void): () => void {
  const layer = { close };
  open.push(layer);
  match();
  return () => {
    if (!open.includes(layer)) return;
    open = open.filter((each) => each !== layer);
    matchSoon();
  };
}

/** Runs what changes the address, but not while the browser is still going back from a closed layer, because one would undo the other. */
export function whenSettled(run: () => void): void {
  if (travelling === undefined) run();
  else waiting.push(run);
}
