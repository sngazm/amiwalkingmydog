self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  const { notification: n, image } = e.data.json();
  e.waitUntil(
    self.registration.showNotification(n.title, {
      body: n.body,
      lang: n.lang,
      icon: "/icon-192.png",
      image,
      tag: n.tag || "walk",
      renotify: true, // 前の通知が残っていても、鳴らして入れ替える
      data: { url: n.navigate },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data.url;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => c.url === url);
      return open ? open.focus() : self.clients.openWindow(url);
    }),
  );
});
