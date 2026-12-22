# Signing in to a service

Some MCP servers belong to a service where you have an account, such as a notes or task service. Such a server shows **Needs sign-in** until you have signed in there. Your password stays with the service. NewHarness only gets the permission you agree to.

Open **MCP** in the menu, choose the MCP server and press **Sign in**. If the service offers several permissions, tick what the assistant may do. What comes next depends on how you open NewHarness, and the dialog shows the right steps by itself.

## When you paste an address

This is the way when the address of your NewHarness starts with `http://`, as on most home servers. Services do not send people back to such an address, so you carry the last piece over yourself.

1. Press **Open the sign-in page**. The service opens in a new tab. Sign in there and agree.
2. The tab then shows a page that cannot be opened. The browser says something like "This site can't be reached" or "Safari can't connect to the server". That is expected, and nothing is broken. What counts is the address of that page.
3. Click or tap the address bar of that tab, select the whole address and copy it. It starts with `http://localhost:47813/return`. Some browsers show it without `http://`, which is fine.
4. Go back to the NewHarness tab, paste the address and press **Finish**.

Do this right away. The dialog shows how much time is left, 15 minutes at most, and some services stop accepting the address much sooner. If it is too late, press **Start again**.

The address works once, only for you and only for this MCP server. Do not send it to anyone, and paste only an address from a sign-in you started yourself.

## When you come back by itself

When you open NewHarness at an `https://` address or at `localhost`, the service sends you back. The tab says that you are signed in, and the dialog closes.

## If something goes wrong

| What you see | What to do |
|---|---|
| The service shows an error about the return address, a "redirect URI" or a "callback" | Press **The service shows an error about the return address** in the dialog. It starts again in the other way. |
| "That is not the address from the sign-in." | You copied another address, perhaps the one of the service's own page. Copy the one from the page that could not be opened. |
| "The service no longer accepts this address." | Press **Start again** and paste the address sooner. |
| The sign-in "runs over plain http" | The service itself has no safe address, so no sign-in is sent there. Use a key instead, or give the service an https address. |

## A client ID and a client secret

Most services need neither. If yours gave you a client ID, enter it under **Edit**. If it also gave you a client secret, tick **The service also gave me a client secret** and enter it. The service will ask you for a return address: enter `http://localhost:47813/return` if you paste the address, or the address of your NewHarness followed by `/api/connector-return` if you come back by itself. For an MCP server that everyone shares, the administrator enters the secret once.
