# 0039: Speech with models the group runs

Date: 2026-12-24

People want to dictate and to have replies read aloud. Browsers can do both, but most send the voice, or the text, to their maker. The server runs no model itself (record 0013).

**Two more roles.** The administrator gives a model the role of listening or of speaking, as with the embedding role. The program behind it is an ordinary connection with the addresses that most such programs share, `/audio/transcriptions` and `/audio/speech`. Turned down: a speech program inside the image. It would make the image much larger for something that Ollama and others already do, and the server would run a model after all.

**A change of roles names only what changes.** The two new roles have a default when they are read, because older servers did not save them. A change with the same defaults would take a role away whenever another was given. So the change has a shape of its own.

**Nothing is kept.** Sound and text pass through memory. There is no file, no row, no history and no line in the log. For that reason the two routes ask for no room on the disk, and a person at their limit can still dictate. What the program behind keeps is not in our hands, so the settings name its machine.

**Only for a page of this server.** Both routes want a session. An API key is refused, because a program can speak to the speech program itself.

**Only one kind of sound gets through.** WAV with the shortest header, 16 kHz, one channel, 16 bits, up to 28 seconds. The server checks every field before the program sees anything, because such programs read many formats and may be careless with a file made to harm them.

**A queue of its own.** A reply can take minutes, and dictating must not wait for it. So each connection has a second queue for speech. On a machine with one graphics card both then run at the same time and slow each other down.

**The microphone** is allowed by the page's policy only at an address where browsers give it at all, and never to a frame of the side panel, whose script a model may have written. It is asked for only by a press. It ends after a minute of silence, after 30 minutes, and when the page is hidden.

**A browser's own recognition** is used only when the browser says that it works on the device, and is told to stay there. The usual one is never started. A person has to choose this way, and the browser is asked about it only at the press of the microphone: a Chromium without the parts for speech crashes at the question.

**Talking is made of the same parts.** It listens as dictating does, sends the message, and speaks the answer sentence by sentence as reading aloud does. So it works with every program that can do those two. Turned down: the addresses for live conversation that a few programs have, because then only those would work and no step could be checked by itself. It uses only the server's model for listening. While it speaks, the page throws away what the microphone hears, so that it does not answer its own voice. A person can choose to talk over it (since 2026-12-25, off at first). Then the page measures for the first second how loud the microphone hears the voice, and takes for the person what is at least three times as loud for 300 ms. Nothing is sent to find that out. The trial of how quick talking is with a real model had not been made when this was built. Nothing can be allowed by voice, because a voice proves nobody's identity and a card has to be read.

**What is given up.**

- Text comes after a pause and not word by word.
- A program that lists no voices gets the name `alloy`, which the usual interface for speech knows. Where that fails, the person types a name.
- The server never changes to the device's voice by itself. The person is asked, because it can sound quite different.

**Not tried yet:** real speech programs, how well they understand German and English, recording on a real iPhone or Android phone, how long an answer takes when talking, and how often talking over it stops the voice by mistake.
