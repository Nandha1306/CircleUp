// The push carries no content, so this shows a fixed text and the inbox holds the details.
self.addEventListener('push', event => {
  event.waitUntil(
    self.registration.showNotification('CircleUp', {
      body: 'You have a new notification.',
      // One tag means a second notice replaces the first instead of piling up.
      tag: 'circleup-inbox',
    }),
  );
});

// Go to an open CircleUp tab, or open one.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(tabs => (tabs[0] ? tabs[0].focus() : self.clients.openWindow('/'))),
  );
});
