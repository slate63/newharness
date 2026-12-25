# 0059: What a computer asks, shown in the conversation

Date: 2026-12-25

A computer with linked folders asks its person before it does certain things. While it waits, the conversation shows the question. This record holds what was settled while that was built.

**The card is the computer's question and not one of the server.** It is the request kind `device`, with `asking` in it. It is there only while the computer has a call open that this conversation made, and only one for each call. A question about any other number is passed over. The card goes away when the computer says that it was answered, when the call ends for whatever reason, and when the connection breaks. After a break the computer asks again, and that is a new card.

**An answer means one card.** The server finds the question by the card itself, not by what the answer says. Another text, or another way to answer, makes another card, and an answer to the old one is refused and not sent. The computer gets the number and the hash and compares them again. If the hash is not that of the title and the text shown, the card has no buttons.

**Two yeses are needed for buttons.** The computer says for each question whether it can be answered elsewhere, and for each folder whether that is allowed at all. The server asks for both, and looks at the second again when the answer comes. When the person takes the permission back, the open card loses its buttons.

**`here` became optional in the answer.** An answer to a waiting command still has `here`. One to a computer's question has `allow`, and may have `feedback`. The kind stays `device`, since a kind can stand only once in the list of answers. What was right before is still right, and the server refuses an answer that has the wrong one of the two or both.

**A person's own click can bring a question too,** such as putting a file back while no reply is under way. The engine had questions only within a reply. It now also keeps such ones beside it.

**A notification depends on whether somebody sits at the computer.** The desktop app says so. Until it has, and for a runner, the server takes it that nobody does. When the person goes away while a question is open, they are told then. A job in this state needs a permission and is not waiting for a device, so its place goes to another job, and it is not paused after seven days: the question itself ends then.

**What the computer sends is shown as text.** Characters that are invisible or turn the direction are shown as their number. The view of a diff leaves out lines that only name files, so a diff with such lines is shown as plain text, where nothing is left out. A text over 400,000 characters is cut and then has no buttons. After 20 questions about one call the call is stopped, and the assistant is told why.

## What is given up

- On the server a question of seven days is counted from the first one of a call. After a restart of the server the work begins anew, and so does the counting.
- If the connection breaks at the moment of an answer, the answer can be lost. The computer then asks again.
- The card does not say why the computer asks, although the computer sends a word for it. Its title says it.
