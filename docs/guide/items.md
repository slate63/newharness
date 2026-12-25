# Documents, pages and code in the side panel

What the assistant makes for you to keep appears beside the chat. You can change it yourself, too.

## Write in it

Press **Edit**. You see the text it is made of: Markdown for a document, the source for code, a page, a drawing or a diagram. If the panel is wide enough, the result stands beside it. Otherwise switch between **Text** and **Result**. Drag the edge of the panel to make it wider.

There is no button for saving. Your text is saved when you pause, and when you press **Done**, close the panel or go to another chat. **Saved** says that the server has it.

What you write within about ten minutes becomes one new version. The arrows beside the version number lead to earlier ones. To go on from an earlier version, press **Make this the newest** first. An item keeps its first version and the newest 199.

The assistant is told what you changed before it answers your next message: the changed lines if there is room for them, and otherwise only that the item changed, so that it reads it first. It also learns when you add or delete an item. A line in the chat says so, such as "The assistant was told that you changed “Plan”."

## Have a part of it changed

You can show the assistant which part you mean instead of describing it.

1. **Select text** in a document or in slides. The whole paragraph, list or table is marked. While you edit, select the exact words in the text.
2. Press **Ask for a change**. A line such as "About: The budget is 900 euros." appears above the message box.
3. Write what you want, and send it. The passage goes with this one message. **Remove**, the cross in that line, takes it away again.

**Point at a part**, the button with the arrow, is another way. In a document or slides, tap a paragraph; with Shift you take all from the last one on. In a page, tap a heading, a picture or anything else. The page is loaded again for this. What you entered in it is there again afterwards, if the page keeps it. With the keyboard, use Tab in a document, the up and down arrows in a page, and Enter to choose. Escape or **Cancel** ends it.

**Edit here** opens only the marked passage of a document or slides below it, to change it yourself. It is saved like everything else.

- A passage has at most 8,000 characters.
- If the item changes before you send, a message says so. Your words stay in the box. Remove the passage or mark it again.
- An earlier version cannot be marked. Press **Make this the newest** first.
- In the library there is no chat to ask in, so only **Edit here** is offered.

## Fill in a sheet

A sheet is a table you can write in at once, without pressing **Edit**. Every change is saved by itself.

- **Choose a cell** with a click or the arrow keys, and type. A click on the chosen cell, a double click, Enter or F2 opens it with what it holds.
- **Enter** saves the cell and goes down, **Tab** goes right, **Escape** leaves the cell as it was. Shift and Enter begin a new line within the cell.
- **Yes or no** is a tick. Dates and columns with fixed choices have a field of their own.
- **Formulas** begin with `=`, for example `=SUM(B2:B9)`. The letter of a column stands beside its name, the number of a row at its left. You see the result; the open cell shows the formula.
- **Press the name of a column** to sort by it, again for the other direction, and once more for the original order. Only what you see is sorted. The sheet keeps its order.
- **Row** and **Column** above the table add and remove rows and columns, at the chosen cell. Formulas follow. When you add a column you choose what it holds: text, numbers, dates, yes or no, or one of several choices. The arrow beside them takes back your last change, up to 200 of them.

If something in the sheet does not fit, a message above it says what and in which row. **Edit as text** shows the text the sheet is made of. There you can also rename a column. A table shows at most 5,000 rows, 60 columns and 20 sheets. A message says when something beyond that was not read. The rest is still in the text.

If the assistant or another window changes the same row while you write in it, both rows are kept. A message says which row to look at, and **Show the row** leads there. Delete the one you do not want. If the row was removed meanwhile, what you wrote is not in the sheet, and a message says so.

## When something else changes the same item

If the assistant or another window of yours changes the item while you write, both changes are put together. If both changed the same line, both lines stay, and a message leads you there. Delete the one you do not want.

## When it cannot be saved

| What you see | What it means |
|---|---|
| "Not saved: no connection. Your text stays here." | Go on writing. It is saved when the connection is back, as long as the page stays open |
| "Not saved:" and a reason | For example, your storage on the server is full. Make room, then press **Try again** |
| "You have unsaved text from before." | The page was loaded again before everything was saved. **Use it** puts your text together with the newest version |
| "This item was deleted. Copy your text if you need it." | It was deleted in another window or with its chat. **Copy your text** takes it along |

Unsaved text is kept for a reload in the same tab only. It is gone when you close the tab, so the browser asks you first. In an incognito chat nothing is kept in the browser, and a reload loses what was not saved.

## Download it

**Download** offers the kinds of file that fit the item. Its text as it is stands there always: Markdown for a document or slides, SVG for a drawing, the web page for a page, and **Source** for the rest. What you typed a moment ago is saved first, so it is in the file. If you look at an earlier version, you get that one.

Some kinds are made by your browser from what it draws:

- **PNG** of a drawing or a diagram is a picture on white, in twice its size and at most 4,000 points wide or high.
- **SVG** of a diagram can be made larger without getting blurred, and changed in a drawing program.
- **Web page** of a document is one file that opens in every browser, with its formulas and diagrams in it. It loads nothing from elsewhere, so a picture that the text names by its address stays a link.

They always have the light colours. If one cannot be made, a message says so; choose another kind then.

The other files are made by the server itself, without a model and without asking another service. If something could not be put into the file as you see it, a message says what.

### A document as Word

Headings use Word's own styles, formulas can be edited there, and `[^1]` with a line `[^1]: Your note` becomes a footnote. The paper is Letter if your browser is set to the US or Canada, and otherwise A4. These things look different in the file:

- Code has no colours.
- A picture from the web is a link, so opening the file tells nobody that you did.
- A formula that Word cannot take, a diagram, and HTML other than simple tags such as `<br>` or `<b>` stand there as their source.

### A sheet as Excel or CSV

- **Excel** keeps the formulas, with numbers, dates and yes or no as such, and offers the choices of a column as a list. Each sheet is a worksheet. What only looks like a formula, or uses a function that sheets here do not have, goes in as text, so the file cannot fetch anything or start a program.
- **CSV** holds the results of the formulas. One sheet gives a `.csv`, several give a `.zip` with one file each. A text that a program could take for a formula, such as `=x` or `+1 234`, gets an apostrophe before it, also in the middle of a cell behind a semicolon, a tab or a line break. For the text exactly as it is, take **Source**.

### Slides as PowerPoint

Titles, lists, tables, columns and your notes stay text that you can go on editing there. A slide with much on it gets smaller type. If it is still too much, the message names the slide, for example "Slide 4 is too full." Diagrams are pictures there. One that could not be drawn, and every formula, is shown as its source. A picture from the web becomes a link, so that nobody learns when you open the file.

### PDF

**PDF** is there for documents, slides, sheets and pages. It opens a tab that prints by itself, and your browser makes the file: choose **Save as PDF** in the print window. If no window comes, press **Print** in the tab, or use the browser's **Share** and then **Print**. The tab's address works for ten minutes only.

| Item | What comes out |
|---|---|
| Document | A4, or Letter if your browser is set to the United States or Canada. Folded parts are opened |
| Slides | One page for each slide, without the notes. A slide that holds too much goes on over more pages |
| Sheet | A wide one on turned paper. If there are many columns, the letters get smaller |
| Page | Its text, tables, pictures and colours. What its scripts draw is missing, and so are fields and buttons |

Page numbers appear in Chrome, Edge and other Chromium browsers. Firefox may print the address of the tab at the top, and leave out the colour behind a page. Both are settings in its print window: **Print headers and footers** and **Print backgrounds**.

## Slides

Slides stand below each other, each with its notes. A slide that holds too much gets smaller type, and scrolls when even that is not enough.

To show them to others, open the menu of the item and choose **Present**. They open in a new tab, one at a time. If an earlier version is open in the panel, that one is presented.

| To | Press or tap |
|---|---|
| Go on | Right arrow, Space, Page Down, or the right half of the screen |
| Go back | Left arrow, Page Up, or the left half |
| Go to the first or last slide | Home or End |
| Show or hide the notes | N. Whoever sees your screen sees them, too |

Links do not open while you present. The tab goes on without a connection, but its address works for ten minutes only. If you load it again after that, open it again from the menu.

## Sheets

An earlier version of a sheet is shown as a table with the results of its formulas. What the sheet cannot read is named above the table.

## Pages you enter something in

A page can hold a list to tick off, a form or a small game. What you enter is kept with the page, if the page is written to keep it, and is there again on all your devices. It is saved about two seconds after you entered it. If the page is open in two places, each shows what was entered in the other. Where both changed the same entry, the later one counts.

Never type a password into a page that the assistant made. Pages with a password field keep nothing.

- **Only in some browsers.** Pages work in Chrome, Edge and other Chromium browsers from version 161. Other browsers cannot stop a page from sending data away, so they show it without its scripts. Press **Ask for a sheet** there to have a sheet instead, which works everywhere.
- **An earlier version** shows what was entered, but keeps nothing new. **Make this the newest** changes that.
- **How much:** 100 entries of at most 100,000 characters each, and 256,000 characters in one page.
- "This page saves too much. Saving is off until you reload it." means that the page has an error. Reload it, and tell the assistant if it comes back.
- **Web page** under **Download** takes along what was entered.

The assistant does not see what you enter. To let it, tick **Let the assistant read what is entered here** in the menu of the page, then ask it about it. From then on it can read the entries of this one page until you take the tick away. It can never write them. For something you both write in, ask for a sheet.

The menu of the page has two more entries for this. **Download what was entered** gives a file in the format JSON. **Clear what was entered** begins anew. It cannot be undone.

## The library

**Library** in the menu at the side lists everything made in your chats and in agent work, what you attached, the files of your projects, and what you kept. The last change stands first.

- **Search** looks in titles and in the text of items, and in the names of files. New text is found about ten seconds after it was saved. **Kind** and **Project** narrow the list.
- **Press a title** to open the item beside the list. You can write in it there as you can beside a chat. The address in the browser leads back to it.
- **New document** and **New sheet** begin an empty one that belongs to no chat. They work without a model.
- **Files** can be downloaded here. They open only in their chat.
- The buttons of a row are those of the item: **Download**, and the menu described below.

When you delete a chat, or a project with its chats, you can keep what was made there. It then stays in the library with all its versions.

What is made in an incognito chat is not listed. To keep some of it, choose **Keep in the library** in the menu of the item. That makes a copy of the newest version, which stays after the chat ends.

## The menu of an item

- **Open the chat it was made in** is there in the library, for items that have a chat.
- **Keep in the library** is there in incognito chats only.
- **Present** is there for slides.
- **Rename** gives it another name.
- **Keep in…** puts the newest version as a file into a project or a folder of a workspace. Choose the kind of file, if the server can make more than one. It replaces nothing: where the name is taken, the file gets a number, such as "Plan (2).md". The file is a copy, so what you write in the item later is not in it. It stays when the chat is deleted, also when that chat was incognito.
- **Copy to a chat** puts a copy of the newest version into another chat or a new one. From an incognito chat, the copy stays in the other chat when you close the incognito one.
- **Share** shows a copy to others on this server, if your administrator allows it. It is not there in incognito chats. See [Sharing a copy](shares.md).
- **Delete** removes it with all its versions. This cannot be undone.
- **Plain text field** replaces the editor with the browser's own text field. Try it if dictation, a screen reader or your keyboard has trouble with the editor. The choice counts for this browser. In the library this entry is missing.
- **Edit as text** is there for sheets, which otherwise are written in as a table.

A text of more than 1,000,000 characters is too long to edit here. You can still download it. An item can hold 2 MB at most.

With the keyboard: Tab leaves the editor until you have typed something in it. After that, press Escape and then Tab. In a sheet, Tab leaves the table at the end of a row.
