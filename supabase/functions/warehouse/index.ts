import { createClient } from "npm:@supabase/supabase-js@2";

const site = Deno.env.get("WAREHOUSE_ORIGIN") ??
  "https://evgeniygorbachev-glitch.github.io";
const mediaToken = Deno.env.get("YANDEX_DISK_TOKEN");
const diskFolder = Deno.env.get("YANDEX_DISK_FOLDER") ?? "/Razberi";
const host = Deno.env.get("SUPABASE_URL")!;
const privileged = createClient(host, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const filename = /^[0-9a-f-]{36}$/;
const mediaTypes = ["image/jpeg", "image/png", "image/webp"];
const avitoHost = "https://api.avito.ru";

type AvitoCredentials = { clientId?: string; clientSecret?: string };

async function savedAvitoCredentials(): Promise<AvitoCredentials> {
  const { data, error } = await privileged.rpc("warehouse_integration_get", { provider: "avito" });
  if (error) throw Error("Avito credential store");
  return data ?? {
    clientId: Deno.env.get("AVITO_CLIENT_ID"),
    clientSecret: Deno.env.get("AVITO_CLIENT_SECRET"),
  };
}

async function avitoAccess(credentials?: AvitoCredentials) {
  const { clientId, clientSecret } = credentials ?? await savedAvitoCredentials();
  if (!clientId || !clientSecret) return { state: "not_configured" } as const;
  const response = await fetch(avitoHost + "/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if ([400, 401, 403].includes(response.status))
    return { state: "bad_credentials" } as const;
  if (!response.ok) throw Error("Avito token request failed");
  const { access_token: token } = await response.json();
  if (typeof token !== "string" || !token) throw Error("Avito token missing");
  return { state: "authenticated", token } as const;
}

function avitoGet(path: string, token: string) {
  return fetch(avitoHost + path, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}

const avitoPartId = /^P-[A-Z0-9-]{1,60}$/;
const avitoCategory = /^[a-z0-9_-]{1,180}$/i;

type CategoryNode = { name?: string; slug?: string; nested?: unknown[] };
type CategoryField = {
  tag?: string;
  label?: string;
  feed_format?: string[];
  content?: { required?: boolean; required_by_dependency?: boolean; dependencies?: unknown[] }[];
  children?: CategoryField[];
};

function partsCategories(nodes: unknown[], parent: string[] = [], result = new Map<string, string>()) {
  for (const node of nodes) {
    if (Array.isArray(node)) {
      partsCategories(node, parent, result);
      continue;
    }
    if (!node || typeof node !== "object") continue;
    const { name, slug, nested } = node as CategoryNode;
    if (typeof name !== "string") {
      partsCategories(Object.values(node), parent, result);
      continue;
    }
    const path = [...parent, name];
    if (typeof slug === "string" && avitoCategory.test(slug) &&
      (path.some((part) => /запчасти|автозапчасти/i.test(part)) || /zapchasti/i.test(slug))) {
      result.set(slug, path.join(" → "));
    }
    if (Array.isArray(nested)) partsCategories(nested, path, result);
  }
  return result;
}

function requiredCategoryFields(fields: CategoryField[], result = new Map<string, { label: string; conditional: boolean }>()) {
  for (const field of fields) {
    if (typeof field.tag === "string" && (!field.feed_format?.length || field.feed_format.includes("xml"))) {
      const rules = field.content || [];
      const required = rules.length > 0 && rules.every((rule) => rule.required && !rule.dependencies?.length);
      if (required || rules.some((rule) => rule.required || rule.required_by_dependency)) {
        const prior = result.get(field.tag);
        const label = typeof field.label === "string" && field.label ? field.label : field.tag;
        result.set(field.tag, { label, conditional: !required && (prior?.conditional ?? true) });
      }
    }
    if (Array.isArray(field.children)) requiredCategoryFields(field.children, result);
  }
  return result;
}

function listingUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && ["avito.ru", "www.avito.ru"].includes(url.hostname) &&
      !url.username && !url.password && !url.port) return url.href;
  } catch {
    return null;
  }
  return null;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  const cors = {
    "Access-Control-Allow-Origin": site,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    Vary: "Origin",
  };
  const json = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: cors });
  if (origin && origin !== site) return json({ error: "Недоступный источник" }, 403);
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });

  const jwt = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!jwt) return json({ error: "Войдите в склад" }, 401);
  const { data: { user } } = await privileged.auth.getUser(jwt);
  if (!user) return json({ error: "Сессия истекла" }, 401);
  const { data: profile } = await privileged.from("warehouse_users")
    .select("role, enabled").eq("id", user.id).maybeSingle();
  if (!profile?.enabled) return json({ error: "Доступ закрыт" }, 403);

  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  try {
    if (action === "avito-credentials" && request.method === "POST") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const { clientId, clientSecret } = await request.json();
      const keyPattern = /^[!-~]{8,256}$/;
      if (typeof clientId !== "string" || typeof clientSecret !== "string" ||
        !keyPattern.test(clientId) || !keyPattern.test(clientSecret))
        return json({ error: "Вставьте оба ключа Авито целиком." }, 400);

      const access = await avitoAccess({ clientId, clientSecret });
      if (access.state !== "authenticated")
        return json({ error: "Авито отклонил новые ключи. Проверьте Client ID и Client Secret." }, 400);

      const { error } = await privileged.rpc("warehouse_integration_set", {
        provider: "avito", credentials: { clientId, clientSecret },
      });
      if (error) return json({ error: "Не удалось сохранить ключи интеграции." }, 502);
      return json({ saved: true });
    }

    if (action === "avito-status" && request.method === "GET") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const access = await avitoAccess();
      if (access.state !== "authenticated") return json(access);
      const result = await avitoGet("/autoload/v2/profile", access.token);
      if (result.status === 403) return json({ state: "access_denied" });
      if (result.status === 404) return json({ state: "profile_missing" });
      if (!result.ok) return json({ error: "Авито не вернул настройки автозагрузки." }, 502);
      const settings = await result.json();
      if (typeof settings.autoload_enabled !== "boolean")
        return json({ error: "Авито вернул неизвестный формат настроек." }, 502);
      return json({
        state: settings.autoload_enabled ? "enabled" : "disabled",
        feedCount: Array.isArray(settings.feeds_data) ? settings.feeds_data.length : 0,
      });
    }

    if (["avito-categories", "avito-category-fields"].includes(action ?? "") && request.method === "GET") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const slug = url.searchParams.get("key") ?? "";
      if (action === "avito-category-fields" && !avitoCategory.test(slug))
        return json({ error: "Выберите раздел из справочника Авито." }, 400);
      const access = await avitoAccess();
      if (access.state !== "authenticated")
        return json({ error: "Проверьте ключи Авито в настройках интеграции." }, 409);
      const route = action === "avito-categories" ? "/tree" : "/node/" + encodeURIComponent(slug) + "/fields";
      const response = await avitoGet("/autoload/v1/user-docs" + route, access.token);
      if (response.status === 403) return json({ error: "Для кабинета закрыт доступ к справочнику Авито." }, 403);
      if (!response.ok) return json({ error: "Не удалось обновить справочник Авито." }, 502);
      const data = await response.json();
      if (action === "avito-categories" && Array.isArray(data.categories)) {
        return json({ categories: Array.from(partsCategories(data.categories), ([id, name]) => ({ id, name })) });
      }
      if (action === "avito-category-fields" && Array.isArray(data.fields)) {
        return json({ fields: Array.from(requiredCategoryFields(data.fields), ([tag, field]) => ({ tag, ...field })) });
      }
      return json({ error: "Авито вернул неизвестный формат справочника." }, 502);
    }

    if (action === "avito-listing-status" && request.method === "POST") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const { ids } = await request.json();
      if (!Array.isArray(ids) || !ids.length || ids.length > 20 ||
        !ids.every((id) => typeof id === "string" && avitoPartId.test(id)))
        return json({ error: "Выберите от 1 до 20 деталей." }, 400);
      const access = await avitoAccess();
      if (access.state !== "authenticated")
        return json({ error: "Проверьте ключи Авито в настройках интеграции." }, 409);
      const query = new URLSearchParams({ query: ids.join(","), perPage: "100" });
      const current = "/autoload/v4/uploads/current/items?" + query;
      const latest = "/autoload/v4/uploads/last_successful/items?" + query;
      const [currentResponse, latestResponse] = await Promise.all([
        avitoGet(current, access.token), avitoGet(latest, access.token),
      ]);
      const listings = new Map();
      // The current report overrides the previous one only for a matching stock ID.
      for (const result of [latestResponse, currentResponse]) {
        if (result.status === 404) continue;
        if (result.status === 403) return json({ error: "Для кабинета закрыт доступ к отчётам Авито." }, 403);
        if (result.status === 429) return json({ error: "Авито ограничил частоту запросов. Повторите чуть позже." }, 429);
        if (!result.ok) return json({ error: "Не удалось получить отчёт Авито." }, 502);
        const { items } = await result.json();
        if (!Array.isArray(items)) return json({ error: "Авито вернул неизвестный формат отчёта." }, 502);
        for (const item of items) {
          if (!ids.includes(item.ad_id)) continue;
          const message = Array.isArray(item.messages)
            ? item.messages.find((entry: { type?: string }) => entry.type === "error")
            : undefined;
          listings.set(item.ad_id, {
            id: item.ad_id,
            state: message ? "error" : item.avito_status === "active" ? "active" : "reported",
            details: typeof message?.title === "string" ? message.title.slice(0, 250) :
              typeof item.section?.title === "string" ? item.section.title.slice(0, 250) : "",
            url: listingUrl(item.url),
          });
        }
      }
      return json({ listings: [...listings.values()] });
    }

    if (action === "create-user" && request.method === "POST") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const { username, password, role } = await request.json();
      if (typeof username !== "string" || !/^[a-z][a-z0-9_-]{2,31}$/.test(username) ||
        typeof password !== "string" || password.length < 8 || password.length > 72 ||
        !["admin", "staff"].includes(role)) return json({ error: "Проверьте логин, пароль и роль" }, 400);
      const { data, error } = await privileged.auth.admin.createUser({
        email: username + "@razberi.example.com", password, email_confirm: true,
      });
      if (error || !data.user) return json({ error: "Не удалось создать учётную запись. Проверьте логин и требования к паролю." }, 400);
      const created = await privileged.from("warehouse_users").insert({ id: data.user.id, username, role });
      if (created.error) {
        await privileged.auth.admin.deleteUser(data.user.id);
        return json({ error: "Не удалось назначить права" }, 500);
      }
      return json({ ok: true });
    }

    if (action === "reset-password" && request.method === "POST") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const { userId, password } = await request.json();
      if (typeof userId !== "string" || !filename.test(userId) || userId === user.id ||
          typeof password !== "string" || password.length < 8 || new TextEncoder().encode(password).length > 72)
        return json({ error: "Проверьте пользователя и длину пароля" }, 400);
      const { data: target, error: targetError } = await privileged.from("warehouse_users").select("id").eq("id", userId).maybeSingle();
      if (targetError || !target) return json({ error: "Пользователь склада не найден" }, 404);
      const { error } = await privileged.auth.admin.updateUserById(userId, { password });
      if (error) return json({ error: "Не удалось сменить пароль. Проверьте требования к новому паролю." }, 400);
      return json({ ok: true });
    }

    const key = url.searchParams.get("key") ?? "";
    const backup = action === "backup";
    if (action !== "photo" && !backup) return json({ error: "Неизвестное действие" }, 404);
    if (backup && (profile.role !== "admin" || request.method !== "POST"))
      return json({ error: "Требуются права администратора" }, 403);
    if (!filename.test(key) || !mediaToken) return json({ error: "Яндекс Диск не настроен" }, 503);
    const diskApi = "https://cloud-api.yandex.net/v1/disk/resources";
    const headers = { Authorization: "OAuth " + mediaToken };
    const path = diskFolder + "/" + (backup ? "backup-" + key + ".zip" : "photo-" + key);

    if (request.method === "GET") {
      const link = await fetch(diskApi + "/download?" + new URLSearchParams({ path }), { headers });
      if (!link.ok) return json({ error: "Фото недоступно" }, 404);
      const file = await fetch((await link.json()).href);
      if (!file.ok) return json({ error: "Не удалось загрузить фото" }, 502);
      return new Response(file.body, { headers: { ...cors, "Cache-Control": "no-store" } });
    }
    if (request.method === "POST") {
      const type = request.headers.get("content-type") ?? "";
      const limit = backup ? 30 * 1024 * 1024 : 15 * 1024 * 1024;
      if (!(backup ? type === "application/zip" : mediaTypes.includes(type)))
        return json({ error: "Недопустимый формат файла" }, 415);
      const reader = request.body?.getReader();
      if (!reader) return json({ error: "Файл отсутствует" }, 400);
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel();
          return json({ error: "Файл превышает лимит загрузки" }, 413);
        }
        chunks.push(new Uint8Array(value));
      }
      const link = await fetch(diskApi + "/upload?" + new URLSearchParams({ path }), { headers });
      if (!link.ok) return json({ error: "Проверьте закрытую папку и права доступа Яндекс Диска" }, 502);
      const uploaded = await fetch((await link.json()).href, {
        method: "PUT", body: new Blob(chunks, { type }),
      });
      return uploaded.ok ? json({ ok: true }) : json({ error: "Диск не принял файл" }, 502);
    }
    return json({ error: "Недопустимый запрос" }, 405);
  } catch {
    return json({ error: "Облачная операция не завершилась. Повторите попытку." }, 502);
  }
});
