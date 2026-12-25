# Notifications on a phone

NewHarness can tell you on your phone, or in a program of yours, when a reply is ready, when something needs your decision and when a job has ended, although no page of NewHarness is open. This page is about that. What a page itself shows is in [Notifications](notices.md).

There are four ways. The first needs a [safe address](address.md), the others work on a home server without a certificate too:

- **This browser**, on a phone or a computer, through the push service of the browser's maker.
- **ntfy**, a free app for iPhone and Android. Messages go through the public server ntfy.sh or through an ntfy server of your own.
- **Webhook**, an address of a program that takes messages, such as Gotify.
- **E-mail**, a mail from one of your own mail accounts to that same account.

Nothing is sent until you have added a device. For the browser an administrator has to switch the push services on, and for ntfy and a webhook they have to allow the host first.

- [What you get, and when](#what-you-get-and-when)
- [In this browser](#in-this-browser)
- [With ntfy.sh](#with-ntfysh)
- [With an ntfy server of your own](#with-an-ntfy-server-of-your-own)
- [With a webhook](#with-a-webhook)
- [By e-mail](#by-e-mail)
- [Choosing what it says, and quiet hours](#choosing-what-it-says-and-quiet-hours)
- [Who reads what](#who-reads-what)
- [For administrators: allowing a host](#for-administrators-allowing-a-host)
- [When nothing arrives](#when-nothing-arrives)

## What you get, and when

- You are told when you are not using any page of NewHarness. A page counts as left when nobody has touched it for three minutes.
- A message goes out after 15 seconds, and only if you have not looked or answered by then.
- Tapping it opens the chat, at the address of NewHarness that you used when you added the device, or at the server's [safe address](address.md) if it has one. Your phone has to be able to reach that address. At home over Wi-Fi it usually can. An address such as `localhost` works only on the computer itself, so add the device while you use the address that your phone uses too.
- You cannot answer or approve anything from the message. You have to open the chat and see what it is about.

## In this browser

The message comes from the browser, or from NewHarness itself if you installed it on the home screen. No other app is needed. The server needs a [safe address](address.md), one that begins with `https://`, and you have to be using it.

1. An administrator opens **Settings**, **Phone and notifications** and switches on **Push services of browser makers** under **What notifications may use**.
2. **On an iPhone or iPad,** first [add NewHarness to the home screen](phone.md) and open it from there. Safari allows this only for an app on the home screen, from iOS 16.4.
3. Open **Settings**, **Phone and notifications**, and press **Add**.
4. Choose **This browser**, look at the name, choose how much a message says, and press **Add**. The browser asks whether it may show notifications: allow it.
5. Press **Test** beside the device.

This belongs to your session in this browser:

- Signing out here ends it. If your session ends in another way, this browser gets one last message, "You were signed out on this phone.", and nothing after that. Sign in and add it again.
- If somebody else signs in here and switches it on, it is theirs from then on.
- Browsers sometimes change their push address by themselves. NewHarness notices that the next time you open it, and keeps what you chose.

## With ntfy.sh

This is the quickest way. ntfy.sh is a public server run by the maker of ntfy, so read [Who reads what](#who-reads-what) first.

1. Install the app **ntfy** on your phone.
2. In NewHarness open **Settings**, **Phone and notifications**, and press **Add**.
3. Choose **ntfy**, give the phone a name, and enter the address `https://ntfy.sh`.
4. An administrator ticks **Allow this server to send notifications to ntfy.sh:443**. Members do not see this tick. If the host is not allowed yet, they are told to ask.
5. Choose how much a message says, press **Add** and enter your password.
6. NewHarness shows a topic, a long made-up word. In the ntfy app, add a subscription and enter exactly this topic. **It is shown only once.** If it is lost, remove the device and add it again.
7. Press **Test** beside the device. A message appears on the phone.

Whoever knows the topic can read what is sent to it, so keep it to yourself.

## With an ntfy server of your own

The steps are the same, with the address of your ntfy server, such as `http://192.168.1.20:8090`. Enter the address alone, without a topic. In addition:

- An administrator ticks **This is in my home network** too, if the server is at home.
- In the ntfy app, turn on the choice of another server when you subscribe, and enter the server's address that NewHarness shows beside the topic.
- If your ntfy server asks for a sign-in, make an access token there and enter it under **Access token or a topic of your own**. You can also name a topic there, if the token may write only to certain ones. A topic that can be guessed can be read by others where the server lets everyone read.

**For an iPhone,** set this in the configuration of your ntfy server, usually `server.yml`, and start it again:

```yaml
upstream-base-url: "https://ntfy.sh"
```

Without it an iPhone may show messages much later, because it lets only messages from Apple's service wake an app. With it, your server tells ntfy.sh that there is something new, without saying what, and the app then fetches the text from your server. Android does not need this.

## With a webhook

A webhook is a web address that a program listens at. NewHarness sends it a POST request with JSON:

```json
{
  "title": "Kitchen plan",
  "message": "It has a question for you.",
  "priority": 8,
  "link": "http://192.168.1.20:8080/#/c/k3v9q2xa",
  "kind": "question",
  "at": "2026-12-23T14:02:00.000Z"
}
```

`priority` is 8 when something waits for your answer or decision, and 5 otherwise. `kind` says what it is about:

| `kind` | What happened |
|---|---|
| `reply` | A reply is ready |
| `question`, `approval` | The assistant has a question, or something needs your decision |
| `job` | A job has ended |
| `schedule` | News of [work that starts by itself](starts.md) |
| `research` | News of your [research](research.md) |
| `pull` | News of a [pull request](pulls.md#pull-requests) you watch |
| `server` | News of the server's certificate. Only administrators get it |
| `test` | You pressed **Test** |

**Gotify** takes this as it is:

1. In Gotify, make an application and copy its token.
2. In NewHarness, press **Add** and choose **Webhook**.
3. Enter the address of Gotify with `/message` at the end, such as `http://192.168.1.20:8070/message`.
4. Open **A header for signing in**. The name is `X-Gotify-Key`, the value is the token.
5. Go on as with ntfy, from allowing the host to **Test**.

Any answer with a number from 200 to 299 counts as taken. An answer that leads to another address counts as a failure and is not followed.

## By e-mail

NewHarness writes you a mail from a mail account that you have connected. It goes to the address of that account and to no other, so there is no receiver to choose.

1. Connect a mail account under **MCP servers**, if you have none yet. It has to be able to send mail, and it has to be switched on.
2. Open **Settings**, **Phone and notifications**, and press **Add**.
3. Choose **E-mail**, give it a name, and choose the account.
4. Choose how much a mail says, press **Add** and enter your password.
5. Press **Test** beside the device. A mail arrives.

The subject is the title of the message. The text is the rest of it and a link to NewHarness. It is plain text.

No administrator has to allow a host for this. The mail goes through the servers of the account, which you agreed to when you connected it.

If the account is removed or switched off, the device is paused at once and says why. Switch the account on again, or add the device anew with another account, and press **Test**.

## Choosing what it says, and quiet hours

Each device has its own choice, which you can change under **Change**. A new one starts at **Nothing**, because a message also shows on the locked screen.

| Choice | Example |
|---|---|
| **Nothing** | "NewHarness: Something is waiting for you." |
| **The title** | "Kitchen plan: It has a question for you." |
| **The title and the beginning** | "Kitchen plan: The reply is ready. I compared three…" |

- Incognito chats always say only that something is waiting.
- Choosing to say more needs your password. Choosing less does not, and it also counts for what has not been sent yet.
- Addresses in a text are replaced by "[link]". The only link is the one to NewHarness.
- **What it tells you** switches single kinds off, for example finished replies. There is no switch for news of a pull request, nor for news of the server's certificate, which administrators get. To hear nothing of a pull request, stop watching it.
- **Quiet hours** hold a device's messages back. At the end one message says how much happened. The time zone is the one you choose there.

You can add up to 10 devices. Each gets at most 30 messages an hour, then one that says there is more.

## Who reads what

| Way | Who reads the text |
|---|---|
| **This browser** | Nobody but the browser. Google (Chrome and others), Mozilla (Firefox), Apple (Safari) or Microsoft (Edge) carries the message. They learn when one came, how long it was, which is always the same, that it was urgent, a code that stands for the chat, and this server's address. |
| **ntfy.sh** | The maker of ntfy runs it. It keeps messages for 12 hours, and the network addresses that contact it for up to 60 days. The ntfy apps from Google Play and the App Store get their messages through Google, and on an iPhone also Apple. They carry the text too. The Android app from F-Droid does without that. |
| **An ntfy server of your own** | Whoever runs it, and everyone who knows the topic if the server lets everyone read. With `upstream-base-url`, ntfy.sh learns that a message came and a code made from the topic, not what it says. |
| **A webhook** | Whoever runs the program. |
| **E-mail** | Your mail provider, and whoever can read your mailbox. A mail program on a phone may show the subject on the locked screen. |

Over `http://` the text and any token travel unencrypted, so use that only in a network you trust. What is said here about ntfy.sh is from its own pages, read on 2026-12-23. It allows 250 messages a day without payment.

## For administrators: allowing a host

You can allow a host while you add a device of your own, or in the part **What notifications may use** on the same screen, which only administrators see. Members can then add devices at that host.

- An entry is one host with one port, such as `192.168.1.20:8090` or `ntfy.sh`.
- Tick **This is in my home network** for a server at home, also when it has a name that leads to a private address. Without the tick the server refuses to connect there.
- An entry opens the host for notifications and for nothing else.
- There can be at most 20 entries.

**Push services of browser makers** lets the server send to Google, Mozilla, Apple and Microsoft, for people who add **This browser**. It is off at first.

## When nothing arrives

Press **Test** beside the device. It sends at once, also in quiet hours.

| What you see | What to do |
|---|---|
| "Sent." but nothing on the phone | Compare the topic and the server in the ntfy app. Look whether the phone allows notifications of that app. On an iPhone with your own ntfy server, see [above](#with-an-ntfy-server-of-your-own). |
| **This browser** is greyed out | The reason stands beside it: the address is not a safe one, an administrator has not switched it on, or on an iPhone the page is not opened from the home screen. |
| "Turn it on again." | The browser no longer takes messages from this server. Remove the device in this browser and add it again. |
| "... is not on the administrator's list for notifications." | An administrator has to allow this host, with exactly this port. |
| "This address leads into your home network." | An administrator ticks **This is in my home network** for this host. |
| "... answered 401." or "403." | The token or the header is missing or wrong. Remove the device and add it again. |
| "... cannot be reached." or "there was no answer" | Look whether the program runs, and whether the port is right. NewHarness runs in a container, where `localhost` means the container itself: use the address of the machine. |
| "This mail account is gone. Choose another." | The account was removed. Remove the device and add it again with another account. |
| "This mail account is switched off. Switch it on again, then press Test." | Open the account under **MCP servers**. Switch it on, or enter what it says is missing there, such as its password. Then press **Test**. |
| "Paused" | Five messages in a row failed. Nothing is sent and nothing is kept for later until a **Test** works. |
| "Paused because all sessions were ended." | This happens after a new password, for example. If you know the device, press **Test**. If you do not, remove it: somebody else may have added it. |
| "Offline mode is on." | An administrator has stopped all connections. Messages from that time are not sent later. |

A message that fails is tried again after 1, 5 and 30 minutes.
