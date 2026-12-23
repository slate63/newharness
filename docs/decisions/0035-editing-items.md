# 0035: Editing what is in the side panel

Date: 2026-12-23

What the model made in the side panel could be looked at and downloaded, and only the model could change it. A person can now write in it themselves.

**Items save by themselves.** People expect that of a document, and versions make it safe. Text is saved a second and a half after the last change, every ten seconds while the typing goes on, and when the editor is left. What a person writes within ten minutes becomes one version, so that the list of versions stays short. Files of a workspace are different: programs read them while they are being written, so those will keep a button for saving.

**Nothing is written over unseen.** Each save names the text it began from, and the server refuses it when that is no longer the newest. The page then moves the person's changes over the newest text and saves again. Where both changed the same line, both lines stay and the page says where. The price is that a line can stand there twice. Turned down: letting the last one win, and asking the person to choose between two whole texts.

**An edit outlives its editor.** Closing the panel or going to another chat closes the editor at once. What is not saved by then stays with the page, which tries again when the connection is back, and says so in the meantime. The browser asks before such a page is closed.

**After a reload the text is offered, not put back.** It stands in the storage of that one tab, with the hash it began from, until it is saved. It is offered and not simply used, because the person may have gone on elsewhere. Nothing is kept there for an incognito chat. Signing out removes it, after a question if something would be lost. When a session ends without the person, the text waits for the same person to sign in again. The page then shows no title, and somebody else who signs in there gets nothing.

**CodeMirror for the text, with a plain text field as the way out.** It works with a phone's own way of marking text and with screen readers, and is loaded only when somebody edits. Turned down: Monaco, whose makers say that it does not support browsers on phones, and an editor that shows formatted text. Such editors write the Markdown anew at each save, so every small change would look like a new document.

**The editor shows an item's text in the interface as text only.** What is drawn from it is still drawn inside the isolated frame. While somebody writes, that frame is replaced by a new one. The page may tell it how far it was scrolled, and the frame may say so. The number is checked like everything else the frame says.

**Slides are presented in a tab of their own.** It is a real link, because browsers block tabs that a page opens by itself, and because a tab can be put on a second screen. The tab has the same rules as the frame: no origin, no session, no connections, and only the app's own script. Its address is given out for slides only. The source of a model's page is never the document of a tab. Links in slides do not open there, because the page that asks before an unknown address is opened is not around it. Speaker's notes appear in the same tab, so the audience sees them, too. There is no second window for the speaker, because this page may open none.

**A passage to be changed will go with the person's next message.** That is not built yet. A hidden request of its own would push the chat out of the model program's cache, and the person would not see what was asked.

**Documents for other programs will be made by the server itself, without the command sandbox.** That is not built yet either. Many home servers have no sandbox, and making a Word file from text needs no commands.

**Not tried yet:** the editor on a real iPhone and Android phone, with dictation, and with VoiceOver and NVDA. Until then the plain text field is there for whoever has trouble with it.

Checked by `apps/web/src/panel/save-item.test.ts`, `apps/web/src/editor/rebase.test.ts`, `tests/unit/chats/side-panel.test.ts`, `tests/e2e/item-editing.spec.ts` and `tests/e2e/slides.spec.ts`.
