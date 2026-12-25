// Loaded before the app: answers its questions, and notes what it wanted of the computer.
const { app, dialog, shell } = require("electron");
const seen = (globalThis.seen = { questions: [], opened: [], relaunched: 0 });
const answer = Number(process.env.NH_ANSWER ?? 1);
dialog.showMessageBox = async (...all) => { const { message, detail } = all.at(-1); seen.questions.push({ message, detail }); return { response: /^Cannot reach|led to another/.test(message) ? Number(process.env.NH_FAILED ?? 0) : answer, checkboxChecked: false }; };
dialog.showMessageBoxSync = (...all) => { const { message, detail } = all.at(-1); seen.questions.push({ message, detail }); return answer; };
shell.openExternal = async (url) => { seen.opened.push(url); };
app.relaunch = () => { seen.relaunched++; };
