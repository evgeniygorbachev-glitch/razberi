const ready = new Promise((resolve, reject) => {
  const r = indexedDB.open("razberi", 1);
  r.onupgradeneeded = () =>
    r.result.createObjectStore("parts", { keyPath: "id" });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
export async function all() {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const r = db.transaction("parts").objectStore("parts").getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function write(parts, replace = false) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("parts", "readwrite"),
      s = tx.objectStore("parts");
    if (replace) s.clear();
    parts.forEach((p) => s.put(p));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
export async function remove(id) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("parts", "readwrite");
    tx.objectStore("parts").delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
