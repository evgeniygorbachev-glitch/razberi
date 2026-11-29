import {
  cloud,
  cloudAll,
  cloudWrite,
  cloudRemove,
  cloudRestore,
} from "./cloud.js";
const ready =
  !cloud &&
  new Promise((resolve, reject) => {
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
  if (cloud) return cloudAll(store);
  const db = await ready;
  return new Promise((resolve, reject) => {
    const r = db.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function write(
  parts,
  replace = false,
  store = "parts",
  onPhotosUploaded,
) {
  if (cloud) return cloudWrite(parts, store, onPhotosUploaded);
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
  if (cloud) return cloudRemove(id);
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("parts", "readwrite");
    tx.objectStore("parts").delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
export async function restoreCatalog(parts, donors) {
  if (cloud) return cloudRestore(parts, donors);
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

export async function addParts(parts) {
  if (cloud) return cloudWrite(parts, "parts");
  const db = await ready;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("parts", "readwrite");
    const store = transaction.objectStore("parts");
    for (const part of parts) store.add(part);
    transaction.oncomplete = resolve;
    transaction.onabort = () => {
      if (transaction.error?.name === "ConstraintError") {
        reject(
          Error(
            "Появился совпадающий артикул. Закройте импорт и выберите файл заново.",
          ),
        );
      } else reject(transaction.error);
    };
  });
}
