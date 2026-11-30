import { createClient, isAuthSessionMissingError } from "@supabase/supabase-js";

const {
  VITE_SUPABASE_URL: url,
  VITE_SUPABASE_PUBLISHABLE_KEY: key,
  VITE_WAREHOUSE_MEDIA: media,
} = import.meta.env;
export const localMode =
  new URLSearchParams(location.search).get("local") === "1";
export const cloud =
  !localMode && url && key
    ? createClient(url, key, { global: { fetch: warehouseFetch } })
    : null;
export const useDisk = media === "yandex";
export const hasIncompleteCloudConfig = Boolean(url) !== Boolean(key);
export let profile;
let revision;
let records;
const uploaded = new WeakMap();
const photoDownloads = new Map();

async function warehouseFetch(input, options = {}) {
  const address = input instanceof Request ? input.url : String(input);
  const transfer =
    address.includes("/storage/v1/object") ||
    /[?&]action=(photo|backup)(?:&|$)/.test(address);
  const autoloadWrite =
    /[?&]action=avito-(profile|prepare-feed|start-upload)(?:&|$)/.test(
      address,
    ) && options.method === "POST";
  const timeout = AbortSignal.timeout(
    transfer ? 90000 : autoloadWrite ? 60000 : 25000,
  );
  const original =
    options.signal ?? (input instanceof Request ? input.signal : null);
  const signal = original ? AbortSignal.any([original, timeout]) : timeout;
  try {
    return await fetch(input, { ...options, signal });
  } catch (error) {
    if (timeout.aborted)
      throw Error(
        "Сервер не ответил вовремя. Проверьте подключение и повторите попытку.",
      );
    throw error;
  }
}

export function emailFor(login) {
  const identifier = login.trim().toLowerCase();
  return identifier.includes("@")
    ? identifier
    : identifier + "@razberi.example.com";
}

const expiredSessionCodes = new Set([
  "bad_jwt",
  "session_not_found",
  "session_expired",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "user_not_found",
]);

export class WarehouseSessionExpired extends Error {
  constructor() {
    super("Сессия истекла. Войдите в общий склад заново.");
  }
}

export async function warehouseSession({ refresh = false } = {}) {
  const { data, error } = refresh
    ? await cloud.auth.refreshSession()
    : await cloud.auth.getSession();
  if (isAuthSessionMissingError(error) || expiredSessionCodes.has(error?.code))
    throw new WarehouseSessionExpired();
  if (error)
    throw Error("Не удалось проверить вход. Проверьте подключение и повторите попытку.");
  return data.session;
}

async function requireWarehouseSession() {
  const session = await warehouseSession();
  if (!session) throw new WarehouseSessionExpired();
  return session;
}

export async function rpc(name, params) {
  await requireWarehouseSession();
  const { data, error } = await cloud.rpc(name, params);
  if (error) {
    if (error.code === "PGRST301" || error.code === "PGRST303")
      throw new WarehouseSessionExpired();
    if (error.code === "42501")
      throw new WarehouseAccessError("Доступ к общему складу закрыт.");
    throw Error(error.message);
  }
  return data;
}

export async function edge(
  action,
  { method = "POST", body, id, type = "application/json" } = {},
) {
  const session = await requireWarehouseSession();
  const endpoint = new URL(url + "/functions/v1/warehouse");
  endpoint.searchParams.set("action", action);
  if (id) endpoint.searchParams.set("key", id);
  const result = await warehouseFetch(endpoint, {
    method,
    body,
    headers: {
      Authorization: "Bearer " + session.access_token,
      apikey: key,
      "Content-Type": type,
    },
  });
  if (result.status === 401) throw new WarehouseSessionExpired();
  if (!result.ok) {
    const failure = await result.json().catch(() => ({}));
    throw Error(failure.error || "Облачная операция не завершилась.");
  }
  return result;
}

export class WarehouseAccessError extends Error {}

export async function enter() {
  profile = await rpc("warehouse_profile");
  if (!profile)
    throw new WarehouseAccessError(
      "У этой учётной записи нет доступа к складу. Обратитесь к администратору.",
    );
}

export async function changeOwnPassword(currentPassword, password) {
  const { data, error: userError } = await cloud.auth.getUser();
  const account = data?.user;
  if (userError || account?.id !== profile.id || !account.email)
    throw Error("Войдите в склад заново, чтобы сменить пароль.");

  // A fresh password sign-in also satisfies Supabase's secure password change
  // requirement for older sessions, including accounts without a real mailbox.
  const { data: signIn, error: signInError } =
    await cloud.auth.signInWithPassword({
      email: account.email,
      password: currentPassword,
    });
  if (signInError?.code === "invalid_credentials")
    throw Error("Текущий пароль не подходит.");
  if (signInError?.status === 429)
    throw Error("Слишком много попыток. Попробуйте чуть позже.");
  if (signInError || signIn?.user?.id !== account.id || !signIn.session)
    throw Error("Не удалось подтвердить вход. Попробуйте ещё раз.");

  const { error } = await cloud.auth.updateUser({
    password,
    current_password: currentPassword,
  });
  if (!error) return;
  const messages = {
    current_password_mismatch: "Текущий пароль не подходит.",
    same_password: "Выберите пароль, который отличается от текущего.",
    weak_password: "Новый пароль не соответствует требованиям.",
    insufficient_aal:
      "Для смены пароля требуется дополнительное подтверждение входа.",
  };
  throw Error(
    messages[error.code] || "Не удалось сменить пароль. Попробуйте ещё раз.",
  );
}

async function downloadPhoto(photo) {
  if (photo.provider === "yandex") {
    const response = await edge("photo", { method: "GET", id: photo.id });
    return new Blob([await response.arrayBuffer()], { type: photo.type });
  }
  const { data, error } = await cloud.storage
    .from("warehouse")
    .download(photo.id);
  if (error) throw Error(error.message);
  return data;
}

const photoKey = (photo) => `${photo.provider || "supabase"}:${photo.id}`;

export function photoBlob(photo) {
  if (photo.blob) return Promise.resolve(photo.blob);
  const key = photoKey(photo);
  if (!photoDownloads.has(key)) {
    photoDownloads.set(key, downloadPhoto(photo).catch((error) => {
      photoDownloads.delete(key);
      throw error;
    }));
  }
  return photoDownloads.get(key);
}

async function putPhoto(photo) {
  if (photo.id && !photo.blob) return photo;
  const existing = uploaded.get(photo.blob);
  if (existing) return existing;
  const descriptor = {
    id: crypto.randomUUID(),
    name: photo.name,
    type: photo.blob.type,
    provider: useDisk ? "yandex" : "supabase",
  };
  if (useDisk) {
    await edge("photo", {
      id: descriptor.id,
      body: photo.blob,
      type: descriptor.type,
    });
  } else {
    const { error } = await cloud.storage
      .from("warehouse")
      .upload(descriptor.id, photo.blob);
    if (error) throw Error(error.message);
  }
  uploaded.set(photo.blob, descriptor);
  photoDownloads.set(photoKey(descriptor), Promise.resolve(photo.blob));
  return descriptor;
}

export async function refreshCatalog() {
  const state = await rpc("warehouse_read");
  if (state.revision < revision) return;
  records = { parts: Object.values(state.parts), donors: Object.values(state.donors) };
  revision = state.revision;
}

export async function cloudAll(store) {
  if (!records) await refreshCatalog();
  return records[store];
}

async function serialize(items, store, onPhotosUploaded) {
  if (store !== "parts")
    return Object.fromEntries(items.map((item) => [item.id, item]));

  const rows = Object.create(null);
  const total = items.reduce((count, item) => count + item.photos.length, 0);
  let completed = 0;
  for (const item of items) {
    const photos = [];
    for (const photo of item.photos) {
      try {
        photos.push(await putPhoto(photo));
      } catch (error) {
        throw Error(
          `Фото ${completed + 1} из ${total}: ${error.message} После повтора уже загруженные фото будут использованы снова.`,
        );
      }
      onPhotosUploaded?.(++completed, total);
    }
    rows[item.id] = { ...item, photos };
  }
  return rows;
}

async function apply(operation, target, payload, expected) {
  revision = await rpc("warehouse_apply", {
    operation,
    target,
    payload,
    expected,
  });
}

async function writeRows(operation, target, payload, expected) {
  const saved = await rpc("warehouse_write", {
    operation,
    target,
    payload,
    expected,
  });
  if (saved.revision < revision) return;
  const updated = new Map(records[target].map((row) => [row.id, row]));
  for (const row of saved.rows) updated.set(row.id, row);
  records[target] = [...updated.values()];
  revision = saved.revision;
}

export async function cloudWrite(items, store, onPhotosUploaded) {
  const expected = revision;
  const payload = await serialize(items, store, onPhotosUploaded);
  await writeRows("put", store, payload, expected);
}

export async function cloudRemove(id) {
  await apply("remove", "parts", id, revision);
  records.parts = records.parts.filter((part) => part.id !== id);
}

export async function cloudRestore(parts, donors) {
  const expected = revision;
  await apply(
    "restore",
    "",
    {
      parts: await serialize(parts, "parts"),
      donors: await serialize(donors, "donors"),
    },
    expected,
  );
  await refreshCatalog();
}

export async function cloudReview(id, action, fields = {}) {
  await writeRows("review", "parts", { id, action, ...fields }, revision);
}
