# A safe address

A new server is reached at an address such as `http://192.168.1.20:8080`. That works at once, but nothing on the way is encrypted, and phones refuse some things there. An address that begins with `https://`, with a certificate your devices trust, changes both. An administrator sets it up in **Settings**, **Address**.

None of the ways here opens the server to the internet. **Never forward its port in your router.**

**Nobody has followed these steps with real devices yet.** [What was tried](#what-was-tried) says more. If something differs from what you see, trust what you see.

- [What it changes](#what-it-changes)
- [Which way](#which-way)
- [Before you begin](#before-you-begin)
- [1. A name and a certificate, made by the server](#1-a-name-and-a-certificate-made-by-the-server)
- [2. The proxy of your NAS](#2-the-proxy-of-your-nas)
- [3. A private network, such as Tailscale](#3-a-private-network-such-as-tailscale)
- [4. A certificate authority of your own](#4-a-certificate-authority-of-your-own)
- [The check, and using the address](#the-check-and-using-the-address)
- [Afterwards](#afterwards)
- [When a phone finds nothing](#when-a-phone-finds-nothing)
- [Other problems](#other-problems)
- [Who learns what](#who-learns-what)
- [What was tried](#what-was-tried)

## What it changes

| | At `http://` | At a safe address |
|---|---|---|
| Chat, files, photos, reading aloud, ntfy, webhook | Works | Works |
| Installing on Android, and sharing to the app | Browsers refuse it | Browsers can allow it |
| Notifications of the browser, while a page is open | Browsers refuse them | Browsers can allow them |
| Passwords and chats on the way | Can be read by someone who listens in on your network | Encrypted |

The address you use now goes on working beside the new one, unless you switch it off.

## Which way

| Way | Good when | What you need | Cost |
|---|---|---|---|
| [1. A name and a certificate](#1-a-name-and-a-certificate-made-by-the-server) | You are not sure. The server does most of it and renews the certificate itself | An account at DuckDNS, or a domain at Cloudflare | Free, or your own domain |
| [2. The proxy of your NAS](#2-the-proxy-of-your-nas) | Your NAS already has a name with a certificate | A NAS with a reverse proxy | Free |
| [3. A private network](#3-a-private-network-such-as-tailscale) | You also want to reach the server away from home | Tailscale, or something like it, on the NAS and on each device | Tailscale is free for up to 6 people |
| [4. An authority of your own](#4-a-certificate-authority-of-your-own) | Nobody outside may learn anything | A few minutes with every device | Free |

## Before you begin

- Sign in as an administrator. Each change asks for your password and stands in the audit log.
- Open NewHarness at the server's own address, with the port your other devices use, such as `http://192.168.1.20:8080`. Ways 1 and 4 keep that port: the new address is then `https://<name>:8080`. You need not open a second port.
- Give the server a fixed address in your router. Otherwise the name leads nowhere one day.
- The page only shows the address when the server was started with one of its own, with `NH_PUBLIC_URL`, a certificate, a panel address or a trusted proxy. Then see [Reaching the server](../administration.md#reaching-the-server).

## 1. A name and a certificate, made by the server

The name leads to the private address of your server, so it is of use only at home. The server proves to the certificate authority Let's Encrypt that the name is yours by writing a text at the name service. Nobody has to reach your server for that.

**With DuckDNS**

1. Sign in at `www.duckdns.org` and add a name there. Use an account only for this, because its token can change every name in it.
2. Copy the token from the top of that page.

**With Cloudflare,** for a domain of your own that Cloudflare looks after

1. In your profile, under **API Tokens**, make a token with the permissions **Zone Read** and **DNS Write**. Limit it to the one domain.
2. Think of a name below the domain that nothing uses yet, such as `home.example.com`. The server also sets `*.home.example.com`. It refuses when records of the kinds A, AAAA or CNAME lead one of the two somewhere else.

**Then in NewHarness**

1. Open **Settings**, **Address**, choose **A name and a certificate, made by this server** and press **Continue**.
2. Choose who keeps the name, and enter the name and the token.
3. Look at **Address of this server at home**. It must be the private address your devices use.
4. Read the terms of Let's Encrypt, tick that you accept them, and press **Get the certificate**.
5. Wait. The page shows **Name set**, **Proof written** and **Certificate received**. This takes a few minutes, and longer if the proof is not seen at once. It goes on without you, also after a restart of the server.
6. Go on with [the check](#the-check-and-using-the-address).

## 2. The proxy of your NAS

A proxy is a program that takes requests with https and passes them on to NewHarness. You set it up on the NAS, and it keeps the certificate. These are the steps for a Synology, put together from descriptions by others. Its menus may differ, and other makers use other names.

1. **Control Panel**, **External Access**, **DDNS**: add a name of the provider Synology and let it get a certificate. Set the external address by hand to the address of the NAS at home, such as `192.168.1.20`. We do not know whether Synology takes a private address. If it does not, use way 1 or 3.
2. **Control Panel**, **Login Portal**, **Advanced**, **Reverse Proxy**: create an entry.
   - From: https, the name, port 443.
   - To: http, `localhost`, and the port of NewHarness, such as 8080.
   - Under **Custom Header**, add **WebSocket**. Without it, live updates do not arrive.
3. **Control Panel**, **Security**, **Certificate**, **Settings**: give the entry the certificate of that name.
4. In NewHarness open **Settings**, **Address**, choose **The proxy of your NAS** and press **Continue**. Enter the https address with nothing after the name, such as `https://name.synology.me`, and press **Try this address**.
5. Go on with [the check](#the-check-and-using-the-address).

With another proxy, three things matter. It must pass on the name in the header `Host` as the browser sent it, pass on WebSocket connections, and not hold back replies. The proxy needs a name. An address in numbers is refused.

## 3. A private network, such as Tailscale

A private network connects your own devices, wherever they are. So this way also works away from home, on every device that belongs to the network.

1. Install Tailscale on the NAS and on the phone, and sign in with both.
2. In its admin console, under **DNS**, switch on **MagicDNS** and **HTTPS certificates**.
3. Run this on the NAS, with the port of NewHarness at the end:

   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:8080
   ```

   Use `serve`, not `funnel`. `funnel` opens the address to the internet.
4. In NewHarness open **Settings**, **Address**, choose **A private network, such as Tailscale** and press **Continue**. Enter the https address the command showed, such as `https://nas.example.ts.net`, and press **Try this address**.
5. Go on with [the check](#the-check-and-using-the-address). Tailscale must be on at the phone.

## 4. A certificate authority of your own

A certificate authority is what a device trusts to vouch for a name. The server makes one that can vouch for your server only, and each device has to be told to trust it.

1. Open **Settings**, **Address**, choose **A certificate authority of your own** and press **Continue**.
2. Enter the names and private addresses of the server, one on each line and five at most. The first becomes the new address. Enter every one that your devices use, because **none can be added later**. The server does not set up the names: a name such as `nas.lan` must already work on your devices. If you are not sure, enter only the address, such as `192.168.1.20`.
3. Press **Make the authority**.
4. On each device, open the address of the file that the page shows, or point the camera at its picture. The file may come over plain http, so somebody on your network could have swapped it. **Compare the fingerprint on the page with the one the device shows** before you trust it.

   **iPhone and iPad**
   1. Open the file in Safari and allow the download.
   2. Open **Settings**, tap **Profile Downloaded** and install it.
   3. Go to **General**, **About**, **Certificate Trust Settings** and switch it on.

   **Android**
   1. Open the file, so that it is downloaded.
   2. Open **Settings**, **Security & privacy**, **More security settings**, **Encryption & credentials**, **Install a certificate**, **CA certificate**. The names differ between makers.
   3. Choose the file.

   A computer has a place of its own for this in its system or browser settings.
5. Go on with [the check](#the-check-and-using-the-address).

The authority's key is destroyed as soon as it has signed all the certificates the server needs for more than ten years. Nobody can make another with it, and neither can the server. It changes from one certificate to the next by itself. **Nobody is told when the last one nears its end.** Remove the address then, and make a new authority.

For one more device later, open **Let your devices trust it** under **Address in use**.

## The check, and using the address

Nothing changes for anybody until you use the new address. It is tried for a day and then forgotten.

1. Press **Make a link**.
2. Open the link on your phone, with its camera or by sending it to yourself. Use the phone's usual browser, not a private window and not a browser inside another app. The link works once and for ten minutes, and needs no sign-in.
3. The phone tests by itself, and the result appears on your page too:

   | Line | When it fails |
   |---|---|
   | This server finds the name | Blocks nothing. Your router may hide the name, see [below](#when-a-phone-finds-nothing) |
   | The page is safe | The page was opened without https, or the browser does not count it as safe |
   | Live updates arrive | The proxy does not pass on WebSocket connections |
   | You stay signed in | The browser did not send the cookie back |
   | The device trusts the certificate | In way 4, finish the steps for this device. Otherwise see whether it was a private window |

4. When all but the first are in order, press **Use this address**.
5. Open the new address and sign in there once more.

**The proxy's address.** In ways 2 and 3 the server sees every request come from the proxy, so the list of sessions shows the proxy's address. If the page offers **Believe the proxy at ...**, you can tick it once you are sure that this is your proxy. Whoever is believed can name any address. With Docker, the proxy and everybody else often seem to come from the same address. Then nothing is offered. The tick changes what is shown, and not how [wrong passwords](../administration.md#wrong-passwords-and-the-proxy) are counted.

## Afterwards

**On your phone.** An icon on the home screen leads to the address it was made at. Remove it and [add it again](phone.md) from the new one. Notifications through ntfy or a webhook lead to the new address by themselves, so every device that gets them has to be able to open it.

**Switching off the address without https.** With ways 1 and 4 you can switch off **Also answer without encryption**, but only while you are at the new address. That shows that it works for you. Whoever opens the old address then reads which one to open instead. When the certificate has ended, the old address answers again by itself, so nobody is locked out by that. With ways 2 and 3 the proxy itself needs the plain address. Close the port at the machine if only the proxy shall reach it, for example with `-p 127.0.0.1:8080:8080` when the proxy runs on the same machine.

**Renewing.**

- Way 1: the server looks once a day and renews in time. **Renew now** does it at once. If renewing fails and a sixth of the certificate's life is left, administrators are told once a day. Offline mode stops renewing, and the page says so.
- Ways 2 and 3: the proxy or the private network does it. NewHarness does not know when that certificate ends.
- Way 4: nothing to do for more than ten years.

**When the server gets another address at home.** In way 1, open NewHarness at its new private address and go to **Settings**, **Address**. The page asks whether the name should lead there. In way 2, change it at the name service. In way 4, an address that is not in the certificate cannot be added, so remove the address and make a new authority.

**Changing to another way.** Set up the new one under **Use another address**. The one in use goes on until the new one has passed its check and you use it. There is one exception: a new authority of your own is refused for a name whose certificate is in use, and for any address in numbers while the certificate in use holds for one. A browser is shown only one certificate for these, so the new one could never pass its check. Remove the address in use first. Until the new one is ready, people use the address without https.

**Removing it.** Press **Remove**. Two seconds later the address stops, and the one without https answers again, also if you had switched it off. The server forgets its token and keys. What remains is for you to delete:

- Way 1: the name at DuckDNS or Cloudflare, and the token there.
- Ways 2 and 3: the entry of the proxy, or the command `tailscale serve`.
- Way 4: the certificate on each device.

## When a phone finds nothing

Go through these in order. "Finds nothing" means that the browser says that the server or the site cannot be found or reached.

1. **Is the phone at home?** It must be in your Wi-Fi and not on mobile data. In way 3, Tailscale must be on instead.
2. **Does the address without https open on the phone?** Try `http://192.168.1.20:8080`, with the private address of your server. If it does not, the name is not the trouble. Look at the Wi-Fi, a guest network, the firewall of the machine and the port.
3. **Is the port there?** In ways 1 and 4 the port belongs to the address, such as `https://ada.duckdns.org:8080`.
4. **Does the router hide the name?** Many routers drop names from outside that lead to a private address, as a protection. This is the usual reason in ways 1 and 2, and the line **This server finds the name** often fails too. Allow this one name in the router. In a FRITZ!Box: **Home Network**, **Network**, **Network Settings**, **DNS rebind protection**. Leave the protection on for everything else.
5. **Does the phone ask somebody else for names?** A private DNS server set on the phone, a VPN or an ad blocker can hide the name too. Switch it off for a moment to see.
6. **Does the name lead to the right place?** Look at the name service which private address stands there. In way 1 compare it with **Leads to** on the page Address. A name that was just changed can take some minutes.
7. **Is it a name of your own router,** such as `nas.lan` in way 4? Some phones and networks do not know it. Use the private address in numbers, which has to be in the certificate.

If the page opens with a warning about the certificate, the phone did find the server. Do not click it away. In way 4 the steps for this device are not finished. In ways 2 and 3 the proxy uses another certificate.

## Other problems

| What you see | What to do |
|---|---|
| "... did not accept the token." | Copy the token again. DuckDNS says the same when the name is not in your account. Press **Give up** and enter it anew, because nothing was kept |
| "The name service has not published the proof yet." | The authority looked three times. Press **Give up** and try again in an hour |
| "... asks us to wait until ..." | Nothing. It goes on by itself |
| "... leads somewhere else already." | At Cloudflare, the name is in use. Choose another, or delete its records there |
| "This page came through a proxy, so the server cannot tell its own port." | Open NewHarness at its own address, such as `http://192.168.1.20:8080`, and do it there |
| "The proxy needs a name or a port of its own." | The address you entered is also the one people use without the proxy. Give the proxy another name or port |
| "The certificate in use is for ... already." | Remove the address in use, then make the new authority |
| "This link has ended." | It was used, or ten minutes are over. Make a new one |
| "This server does not answer to that address." | The name is not the one that was set up. Look for a typing error |
| "Open https://... instead." | The address without https was switched off |
| The address without https is off, and the safe one cannot be found any more | At home, open the server's private address with https, such as `https://192.168.1.20:8080`. The browser warns, because the certificate is for the name. For this one repair, and only in your own network, go past the warning, sign in, and switch **Also answer without encryption** on again. This was not tried on a phone |

## Who learns what

| Way | Who learns what |
|---|---|
| 1 | The name service: your e-mail address from your account there, the name, the private address it leads to, and your public address. Let's Encrypt: the name and your public address. The name stays in public lists for ever |
| 2 | The maker of the NAS: the name and your public address. The name of the certificate is public |
| 3 | Its operator: your devices and their names. The name of the certificate is public |
| 4 | Nobody |

A name in a public list tells that it exists. In way 1 anybody can also ask which private address it leads to. Neither lets anybody in from the internet. Choose a name that says nothing about you.

In way 1 the server itself contacts the name service and Let's Encrypt. Both are open to it only while this way is tried or used, and they appear in the connection log. In the other ways the server contacts nobody. See also [Privacy](../privacy.md).

## What was tried

As of 2026-12-23, only automated tests on a computer, with a pretended name service, a pretended certificate authority and a small proxy made for the test. The check, the change to the new address and the renewal passed there, and so did an authority of your own.

**Not tried:** DuckDNS, Cloudflare and Let's Encrypt themselves, any router, a Synology, Tailscale, an iPhone or iPad, and an Android phone. Nobody has followed any of the four ways from this text alone. The steps in the menus of phones, NAS and router were only read about.
