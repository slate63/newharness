# Pictures

## Where you see them

| Where | What is shown |
|---|---|
| The message box | A small square beside the name, as soon as you attach a picture |
| A message you sent | The picture, up to 240 points high |
| Below a step that made one | The picture on its card |
| **Files** beside a chat | A small square in the list, and the picture when you open the file |
| A file of a workspace | The picture when you choose the file |

Choose a picture to see it as large as the window allows. **Escape** or **Close** goes back to where you were.

NewHarness shows PNG, JPEG, GIF, WebP, AVIF, BMP and SVG. The beginning of the file decides what it is, not its name. A picture without a background stands on white, in the dark theme too. For an SVG file the source is shown below the drawing.

Whether the model can see a picture is another question. The file you attach says so: "This model cannot see pictures." means that only you see it.

## Taking a photo

On a phone or tablet the paperclip offers **Take a photo** and **Choose a file**. This works over plain http too.

Your browser draws a photo that you take this way again before it leaves the phone: upright, at most 2,048 points long, as a JPEG. What the camera noted in the file, such as the place and the kind of phone, is not in it, so your server never receives it. The photo is named after the time on your phone, for example "Photo 2026-12-22 14.02.jpg".

If your browser cannot draw the photo again, for the reasons listed under "Smaller copies for the model", the photo is attached as it is, and the file says: "This photo still holds the place it was taken." Remove it if you do not want that. In a new chat nothing has left your phone before you send. In a chat that has begun, files go to your server as soon as you attach them, and **Remove** deletes them there.

A photo that you choose with **Choose a file**, drop or paste is attached as it is, with everything that is noted in it.

## Smaller copies for the model

A model gains nothing from a very large picture, and reading one takes long. So your browser makes a smaller copy when you attach a picture that is

- longer than 1,024 points on one side, or 1,568 for a model that can read 64,000 tokens or more
- heavier than 1.5 MB
- neither PNG nor JPEG, because not every model program takes other kinds

The file you attach then says, for example: "The model sees a smaller copy, 1,024 × 768." The copy stands upright, and what the camera noted in the photo, such as the place, is not in it. You still see your own picture. Of a moving picture the model sees one frame.

If your browser cannot make the copy, your message goes out all the same, and the model is shown the original if it can be. This happens when

- the browser does not know the kind of picture. Photos of an iPhone (HEIC) can be copied in Safari, but not in most other browsers
- the browser disturbs what pages draw, to protect you from being recognised
- the picture has more than 50 million points or more than 25 MB

Small details can be lost in a copy. For small print, attach only the part of the picture that matters.

## When the assistant looks at a picture itself

The assistant can look at a picture that lies in the workspace of the conversation, for example a chart that a command made. Ask for it: "Look at chart.png. Are the labels readable?" The picture then stands below the step, so you see what the assistant looked at. This works in conversations that began after the server was updated, and only with a model that can see.

- It looks at up to four pictures in one step, and at more in the next.
- What it looked at is kept as a copy with the files of the conversation. If the file changes later, the assistant has to look again.
- A PNG or JPEG with up to 4 million points and 3 MB goes to the model as it is, with everything that is noted in the file. For a larger one, or another kind, your browser makes a smaller copy. So keep the conversation open on one of your devices. If no page answers within 10 seconds, the assistant goes on without the picture and is told why.
- An SVG drawing is read as text.
- Words in a picture can try to steer the assistant, like any text that you did not write.

If the model cannot see pictures, the assistant is told so. You still see the picture.

## When a model program refuses a picture

Some model programs refuse a kind of picture, such as WebP, although the model can see. Then your message goes to the model without it, and the chat says: "The model program did not accept photo.webp, so the model has not seen it." The picture is not sent again in this chat. Attach it as PNG or JPEG instead.

## Moving pictures

A moving picture has a button **Stop** below it, and **Play** to go on. If your device is set to show less motion, it stands still from the start. In the small squares nothing moves. An SVG drawing that moves by itself has no such button.

## When a picture is not shown

| What you see | What it means |
|---|---|
| "Too large to show here:" and its size | It has more than 50 million points or more than 25 MB, which can be too much for a browser. Where there is a download, open it with a program on your device |
| "This picture cannot be shown." | The file is damaged, is no picture although its name says so, or your browser does not know its kind |

## What is protected

- A picture that an answer names on another site is never loaded, because that site would learn that you are reading. You see a link instead.
- An SVG file can hold scripts and outside addresses. Neither works when it is shown here.
- The server reads only the beginning of a picture to learn its kind and size. Drawing it is left to your browser.
