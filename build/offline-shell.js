import { createHash } from "node:crypto";

export function offlineShell() {
  return {
    name: "razberi-offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((name) => /^(index\.html|assets\/.+\.(js|css))$/.test(name))
        .sort();
      const version = createHash("sha256")
        .update(files.join("\n"))
        .digest("hex")
        .slice(0, 16);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: `
const prefix = "razberi-shell:" + self.registration.scope + ":";
const cacheName = prefix + "${version}";
const entry = new URL("index.html", self.registration.scope);
const files = new Set(${JSON.stringify(files)}.map(name => new URL(name, self.registration.scope).href));
self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll([...files].map(url => new Request(url, { cache: "reload" })))
  ));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys())
      .filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== entry.origin) return;
  if (request.mode === "navigate" &&
      (url.pathname === entry.pathname || url.pathname === new URL(".", entry).pathname)) {
    event.respondWith(fetch(request, { cache: "no-cache" }).catch(async () =>
      (await (await caches.open(cacheName)).match(entry.href)) || Response.error()
    ));
  } else if (files.has(url.href)) {
    event.respondWith((async () =>
      (await (await caches.open(cacheName)).match(request)) || fetch(request)
    )());
  }
});
`,
      });
    },
  };
}
