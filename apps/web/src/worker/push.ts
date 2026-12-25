declare const self: ServiceWorkerGlobalScope;

/** What stays with a notification, for the click on it. Of this server's own pages it is the part after the #, or a whole address. */
type Kept = { address?: unknown };
type News = { title: string; body: string; navigate: string; tag: string };

/** What the server sent. A message that cannot be read is shown too: a browser takes the permission away from an app that gets messages and says nothing. */
function read(data: PushMessageData | null): News {
  const news: News = { title: "NewHarness", body: "Something is waiting for you.", navigate: "/", tag: "unread" };
  try {
    const sent = (data?.json() as { notification?: Record<string, unknown> } | undefined)?.notification ?? {};
    for (const name of Object.keys(news) as (keyof News)[]) { const value = sent[name]; if (typeof value === "string" && value) news[name] = value; }
  } catch { /* It says that there is something, and no more. */ }
  return news;
}

async function show({ title, body, navigate, tag }: News): Promise<void> {
  await self.registration.showNotification(title, { body, tag, icon: "/icon-192.png", data: { address: navigate } satisfies Kept });
  // A mark on the app's icon, where the system has one.
  if ("setAppBadge" in self.navigator) await self.navigator.setAppBadge().catch(() => undefined);
}

/** Takes an open page to the front and sends it there, or opens one. */
async function open(address: string): Promise<void> {
  const place = URL.canParse(address, self.location.origin) ? new URL(address, self.location.origin) : new URL(self.location.origin);
  if (!/^https?:$/.test(place.protocol)) return;
  const pages = place.origin === self.location.origin ? await self.clients.matchAll({ type: "window" }) : [];
  const page = pages.find(({ focused }) => focused) ?? pages.find(({ visibilityState }) => visibilityState === "visible") ?? pages[0];
  if (!page) return void await self.clients.openWindow(place.href);
  await page.focus().catch(() => undefined);
  page.postMessage({ open: place.hash });
}

export function answerPush(): void {
  self.addEventListener("push", (event) => event.waitUntil(show(read(event.data))));
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const { address } = (event.notification.data ?? {}) as Kept;
    event.waitUntil(open(typeof address === "string" ? address : "/"));
  });
}
