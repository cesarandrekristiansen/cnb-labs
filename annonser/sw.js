// CNB Labs: enkel service worker så siden kan legges på hjemskjermen.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
