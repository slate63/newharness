// Without a driver: the next question comes in the very moment of the last answer, or all are asked at once. Every 5 ms all windows on the screen are looked at.
const { BrowserWindow, app } = require("electron");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
process.on("unhandledRejection", (error) => { console.log("SELF FAILED", error); app.exit(1); });
const visible = () => BrowserWindow.getAllWindows().filter((each) => !each.isDestroyed() && each.webContents && !each.webContents.isDestroyed() && each.webContents.getURL().endsWith("/question.html") && each.isVisible());
(async () => {
  while (!globalThis.open?.askQuestion) await wait(50);
  const count = 25;
  let most = 0, empty = 0, looked = 0, isOver = false;
  const texts = new Map();
  void (async () => {
    while (!isOver) {
      const all = visible();
      most = Math.max(most, all.length);
      for (const window of all) {
        const text = await window.webContents.executeJavaScript("[document.getElementById('title').textContent, document.getElementById('subject').textContent, document.getElementById('yes').textContent].join('|')").catch(() => undefined);
        if (text === undefined) continue;
        looked++;
        texts.set(window.id, text);
        if (/^\||\|\||\|$/.test(text)) empty++;
      }
      await wait(5);
    }
  })();
  for (const way of ["one after the other", "all at once"]) {
    most = empty = looked = 0; texts.clear();
    const answers = [], used = new Set();
    const ask = (i) => globalThis.open.askQuestion({ title: `Question ${i}?`, subject: `subject ${i}`, kind: "text", asksWhy: true }).then((answer) => { answers.push(answer.allow); if (way !== "all at once" && i + 1 < count) void ask(i + 1); });
    if (way === "all at once") for (let i = 0; i < count; i++) void ask(i); else void ask(0);
    const begun = performance.now();
    while (answers.length < count && performance.now() - begun < 70_000) {
      const window = visible().find((each) => !used.has(each.id));
      if (!window) { await wait(5); continue; }
      used.add(window.id);
      await wait(650);
      if (!window.isDestroyed()) window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    }
    const right = [...texts.values()].every((text, i) => text === `Question ${i}?|subject ${i}|Allow`);
    console.log("SELF", process.platform, way, JSON.stringify({ answered: answers.length, allowed: answers.filter(Boolean).length, windows: used.size, atMostOnScreen: most, looked, empty, eachInOrderAndWhole: right && texts.size === count }));
  }
  isOver = true;
  app.exit(0);
})();
