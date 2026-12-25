# Speaking and listening

## Reading aloud

Under each finished reply is a button with a loudspeaker, **Read aloud**. Your phone or computer then reads the reply to you with its own voice. This works at a plain `http://` address too, and needs no other program and no model for speech.

While it reads, a bar stands above the message box:

| Button | What it does |
|---|---|
| **Back**, **Next** | One sentence back or on |
| **Pause**, **Go on** | Goes on with the sentence it was paused in, from its beginning |
| **Speed** | From 0.7 to 1.5 times as fast. The sentence begins again |
| **Stop** | Ends it |

The part being read is marked, and the page follows it. If you scroll, the page stays where you are; **Back** and **Next** bring you to the marked part again. Reading ends when you leave the chat, sign out or have another reply read.

### What is read

Only the words of the reply, never its reasoning or its steps. Some things are named and not read:

| In the reply | What you hear |
|---|---|
| Code | "Code, 12 lines." |
| A small table, up to three columns and three rows | Each row: "Name: Anna, Age: 4." |
| A larger table | "Table with 8 rows." |
| A link | Its words. An address alone is "Link." |
| A formula | "Formula." |
| A picture | Its description, or "Picture." |

### Voices

Only voices that work on the device itself are used. Some browsers also offer voices that send the text to the browser's maker. NewHarness leaves these out and does not show them.

The language is guessed from the words of the reply, and your device chooses a voice for it. To choose one yourself, open **Settings**, **General**, **Speaking and listening**. It is used for replies in its language. Speed and voice are kept with your account. On a device that does not have the voice, another one is used.

### When it does not read

| What you see | What it means |
|---|---|
| "This device has no voice for German. Add one in its settings." | Add a voice for that language in the settings of your phone or computer, often under accessibility or speech. Then load the page again. |
| "This browser does not start to speak. Tap Read aloud once more." | Nothing was heard for five seconds. Some browsers need a second press. Look at the volume and the silent switch too. |
| "This browser stopped speaking. Tap Read aloud once more." | The voice broke off in the middle. |
| There is no button | This browser cannot speak. |
| "The voice stopped: …" | The server's voice failed. The rest says why. **Read with this device's voice** goes on from there. |

### The server's voice

If the administrator has chosen a model for speaking, **Settings**, **General**, **Speaking and listening** also offers **Read aloud with: The server's voice**. The text of the reply then goes to the program that runs this model, sentence by sentence. The page names its machine. The server keeps neither the text nor the sound, and never changes from one voice to the other by itself.

## Dictating

Beside the send button is a microphone, **Dictate**. Press it and speak. Your words appear in the message box where the cursor is, a part at a time, usually after a pause. Press again, or press Escape, to stop. Nothing is sent by itself: read the text, correct it, then send. If you press **Send** while you speak, the message goes once everything you said is written.

It stops by itself after a minute in which nobody spoke, after 30 minutes, and when you leave the page or the chat.

This needs two things:

1. **A safe address.** Browsers give the microphone only to `https://` or to `localhost`. See [the guide to addresses](address.md). At a plain `http://` address, the microphone key of your phone's own keyboard may work.
2. **A model for listening.** The administrator chooses it, see below. Some browsers can also recognise speech on the device itself. You can choose that under **Speaking and listening**, and it is used only when it really happens on the device. The usual recognition of browsers sends your voice to their maker and is never started.

**Speaking and listening** in **Settings**, **General** says where your voice goes. There you can also choose the language you speak. Without a choice the model recognises it each time, which can go wrong with short sentences.

The sound is only ever in memory, on your device and on the server. No file, no list and no log has it. What the speech program keeps is up to that program.

| What you see | What it means |
|---|---|
| "[not understood 1]" in the text | The speech program failed twice at this part. **Try again** above the text sends it once more. If you send the message, the mark is left out. |
| "The speech program cannot keep up." | It is slower than you speak. Wait until all is written, then go on. A smaller model helps. |
| "The browser blocks the microphone for this address." | Allow it in the browser's settings for this page. |
| The phone asks for the microphone each time | An app installed on an iPhone does that at every start. |

## Talking

In a chat that has begun, **Talk** stands below the message box. It opens a view over the whole screen: you speak, the assistant answers aloud, and then it listens again. Everything said also stands in the chat, word for word.

| On the screen | What happens |
|---|---|
| **Listening** | Speak. When you have been quiet for a moment, what you said is sent by itself |
| **Thinking** | Your words are turned into text and the answer begins. After two seconds a soft tone says that you were heard |
| **Speaking** | The answer is spoken from its first sentence on, while the rest is still being written |
| **Paused** | The microphone is off |

Tap the large sign while it speaks or thinks, and it listens to you again. What it had not said yet stays in the chat. **Pause** turns the microphone off, **End** closes the view. While it speaks, nothing you say is heard, unless you turn on **Talk over the voice**.

The assistant is asked to answer in one to three short sentences and does not think at length first.

It needs a safe address and a model for listening, as dictating does. It speaks with the voice you chose for reading aloud: one of this device, or the server's. If you chose recognition on the device for dictating, talking cannot be used, because it needs the server's model. If you hid the microphone, **Talk** is hidden too.

How long you have to be quiet is set under **Settings**, **General**, **Speaking and listening**: **End of what you say**, from 0.6 to 2 seconds. Choose more if it interrupts you, less if it answers too slowly. After two minutes without any quiet, what was said so far is sent.

**Talk over the voice** is in the same place and off at first. With it, you can simply begin to speak while the assistant does: it stops, and your first words count. It works best with headphones. With a loudspeaker the microphone hears the assistant too, so you have to be clearly louder than what it hears of it. In the first second of an answer it is still measuring that, and only a tap stops it. If it stops by itself, turn the setting off or use headphones. The sound is compared on your device, and what you do not say over the voice goes nowhere.

Nothing is allowed or answered by voice. When the assistant needs a decision, it goes silent and shows the card. Decide on the screen, then tap **Go on**. Talking works only in chats, not in agent work.

The screen stays on while you talk, if the browser can do that. When you lock the phone or turn to another page, talking pauses and the microphone is given back.

| What you see | What it means |
|---|---|
| "I hear nothing. Tap to go on." | Three times in a row there was no word, or nobody spoke for a minute. |
| "I could not understand that. Say it again, or type it." | The speech program failed twice at what you said. |
| "The connection is lost. Tap to go on when it is back." | What could not be sent waits in the message box. |
| "The model takes long. The answer will be in the chat." | There was no answer for a minute. It is still being written. |
| "The answer broke off. Tap to ask again." | The model failed. A tap sends the same words again. |

## Models for speech

For administrators. Under **Settings**, **Models**, **Which model does what** there is **Listening** and **Speaking**. They can be on different connections, and **Test speech** tries both with one sentence.

LM Studio has no models for speech. Add a second program beside it as another connection. According to their own documentation, these can do it:

| Program | Listening | Speaking |
|---|---|---|
| Ollama | yes | yes |
| llama.cpp server | yes | yes |
| whisper.cpp, started with `--inference-path /v1/audio/transcriptions` | yes | no |
| Kokoro-FastAPI | no | yes, without German |
| Speaches, LocalAI | yes | yes |

Choose **OpenAI-compatible endpoint** for one that has no kind of its own. If it does not list its models, name the model under **Custom settings**. NewHarness recognises a model for speech by its name, such as `whisper` or `kokoro`.
