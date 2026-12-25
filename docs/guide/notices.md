# Notifications

NewHarness tells you when a reply is ready, when something needs your decision, when a job has ended, when [work that starts by itself](starts.md) has news, such as that it could not start, and when [research](research.md) has a plan, a report or a problem. A reply that was cut off or that a problem stopped counts too, and so does work that paused. It does so once, where you are:

- **You are looking at that chat:** nothing, because you see it yourself.
- **You are on another screen of NewHarness:** a message at the top of the page, with **Open**.
- **You are in another tab or program:** one notification of your browser for each browser you are signed in with, however many pages are open in it. If you have not switched notifications on, or the browser cannot show them, the message appears in the page instead: a hidden tab keeps it until you come back, and a page that is still on your screen beside another program shows it for six seconds.

A chat in which something ended while you did not look at it has a dot beside its title in the list, on every device, until you open it. While something works there, the list shows that instead.

Opening the chat, or answering its question, takes the message and the notification back on every device. A page counts as left when nobody has touched it for three minutes. If nobody has followed up a message in the page three minutes later, and you have left by then, your browser shows it too.

The title of the tab begins with the number of chats you have not looked at since something in them ended, such as **(2)**, and its icon has a red mark. Archived chats do not count. Nor do jobs, which have a list of their own.

You are not told about a reply that took less than five seconds, that you stopped, or that a program started with an API key. A question is always told. Replies in one chat are told at most once in 30 seconds. A chat you were not told about still gets its dot and counts in the tab if you did not see the reply end.

To hear of something when you are not at a page of NewHarness, for example on your phone, see [Notifications on a phone](notifications.md).

## Settings

Open **Settings**, **General**. The three switches hold for you on every device.

| Switch | What it does |
|---|---|
| **Notifications** | Lets your browser show notifications. The browser asks for permission, and each browser asks for itself. In another browser, switch this off and on again to be asked there. |
| **Show the beginning of the reply** | Off, a notification gives the title of the chat and says that there is something. On, it shows the first words too, which others may read on a locked screen. A private chat never shows its title or its words. |
| **Sound** | Two short tones with every notification, while a page of NewHarness is open. Browsers allow no sound before you have clicked or typed in the page once. |

## When your browser shows none

| What you see | What it means |
|---|---|
| "This address has no certificate, so browsers do not allow notifications." | You open NewHarness at an address that starts with `http://`, as on most home servers. The number in the tab, the messages in the page and the sound work there. For notifications the server needs an `https://` address, see [Reaching the server](../administration.md#reaching-the-server). |
| "This browser shows notifications only for an installed app." | Most browsers on phones. The number in the tab, the messages in the page and the sound still work. |
| "The browser is blocking notifications for this address." | You, or someone before you, answered no when the browser asked. Allow them in the browser's settings for this address. |

Your browser shows nothing once every page of NewHarness is closed. To be told then too, see [Notifications on a phone](notifications.md).
