/*
 * Puts the theme remembered on this device in place before anything is drawn. It has to be a plain file that the page
 * waits for: the content policy allows no script inside the page, and a module may run after the first paint.
 */
(() => {
  const root = document.documentElement;
  const bars = document.querySelectorAll('meta[name="theme-color"]');
  const scheme = document.querySelector('meta[name="color-scheme"]');
  // The browser's own bars and the empty page before the styles arrive follow the choice too, now and whenever it changes.
  const follow = () => {
    const chosen = root.dataset.theme;
    scheme.content = chosen ?? "light dark";
    for (const bar of bars) bar.media = !chosen ? `(prefers-color-scheme: ${bar.dataset.scheme})` : bar.dataset.scheme === chosen ? "all" : "not all";
  };
  let remembered = null;
  try {
    // The same key as in src/state/preferences.ts.
    remembered = localStorage.getItem("newharness.theme");
  } catch {
    // Storage may be switched off; the page then follows the device until the settings arrive.
  }
  if (remembered === "light" || remembered === "dark") root.dataset.theme = remembered;
  follow();
  new MutationObserver(follow).observe(root, { attributeFilter: ["data-theme"] });
})();
