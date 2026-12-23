# On the home screen of a phone

NewHarness is a web page, not an app from a store. You can still put it on the home screen, where it has an icon and, on an iPhone or when Android installs it, a window of its own without the browser's bars. **Settings**, **Phone and notifications** shows what is possible on the phone you are holding, under **On this phone**. On a computer this part is not shown.

The app is the same page from the same server. It works only while the phone can reach the server, so at home that is usually over your Wi-Fi.

At an address with https, the browser keeps the app's own files, such as its program and fonts, so that it opens quickly. Without a connection it still opens, and says that the server is not answering. Your chats, files and settings are never kept on the phone. When you sign out, the app's files are deleted as well. After an update of the server, the next time you open or reload the page you have the new version.

## iPhone and iPad

This works with every address, also without https.

1. Open NewHarness in **Safari**, at the address you want to keep using.
2. Tap **Share**, then **Add to Home Screen**. In newer versions of Safari, Share can be behind the button with three dots.
3. Open NewHarness from the home screen and sign in once more. The app keeps its own data, apart from Safari's.

## Android

What you get depends on the address.

| Address | What Android does |
|---|---|
| Begins with `https://`, with a certificate the phone trusts | Chrome can install NewHarness as an app. After about half a minute of use, the button **Install** appears under **On this phone** |
| Begins with `http://`, as on most home servers | Android does not install it. **Add to Home screen** in the browser's menu puts a shortcut there, which opens NewHarness in the browser |

When Chrome installs the app, Google learns the name, the icons and the address of your server. Other browsers may tell their own makers. A shortcut needs none of that.

Holding the icon of the installed app offers **New chat**.

If **Install** does not appear, NewHarness may be installed already, the browser may not trust the certificate, or it may keep installing in its own menu and not tell the page, as Firefox does. Look in the browser's menu then.

How to give the server an address with https is in the [administration guide](../administration.md#reaching-the-server).

## When the address changes

The icon leads to the address it was made at. If the server gets another one, remove the icon and add it again from the new address.
