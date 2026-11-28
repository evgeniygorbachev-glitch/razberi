const ready = new Promise((resolve, reject) => {
  const r = indexedDB.open("razberi", 2);
  r.onupgradeneeded = () => {
    for (const name of ["parts", "donors"])
      if (!r.result.objectStoreNames.contains(name))
        r.result.createObjectStore(name, { keyPath: "id" });
  };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
export async function all(store = "parts") {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function write(parts, replace = false, store = "parts") {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite"),
      s = tx.objectStore(store);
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
export async function restoreCatalog(parts, donors) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["parts", "donors"], "readwrite");
    for (const [name, records] of [
      ["parts", parts],
      ["donors", donors],
    ]) {
      const store = tx.objectStore(name);
      store.clear();
      records.forEach((r) => store.put(r));
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
