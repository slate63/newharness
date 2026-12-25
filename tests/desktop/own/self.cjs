// Without a driver: one question right after the other, each answered by keys, and how long each took to appear.
const { BrowserWindow, app } = require("electron");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
process.on("unhandledRejection", (error) => { console.log("SELF FAILED", error); app.exit(1); });
(async () => {
  while (!globalThis.open?.askQuestion) await wait(50);
  const took = [];
  for (let i = 0; i < 25; i++) {
    const begun = performance.now();
    const answer = globalThis.open.askQuestion({ title: `Question ${i}?`, subject: "x", kind: "text", asksWhy: true });
    let window;
    while (!(window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("/question.html") && each.isVisible())) && performance.now() - begun < 8000) await wait(5);
    const said = window ? await window.webContents.executeJavaScript("document.getElementById('title').textContent + '|' + document.getElementById('yes').textContent") : "NOT SHOWN";
    took.push(`${Math.round(performance.now() - begun)} ms ${said}`);
    if (!window) { console.log("SELF windows", JSON.stringify(BrowserWindow.getAllWindows().map((each) => [each.id, each.webContents.getURL(), each.isVisible(), each.webContents.isLoading()]))); break; }
    await wait(600);
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    const how = await Promise.race([answer, wait(3000)]);
    if (how?.allow !== false) took.push("NO ANSWER");
    while (!window.isDestroyed()) await wait(1);
  }
  console.log("SELF", process.platform, JSON.stringify(took, null, 1));
  app.exit(0);
})();
