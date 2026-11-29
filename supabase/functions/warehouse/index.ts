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

type AutoloadFeed = { feed_name: string; feed_url: string };
type AutoloadSchedule = { weekdays: number[]; time_slots: number[]; rate: number };
type AutoloadProfile = {
  autoload_enabled: boolean;
  feeds_data: AutoloadFeed[] | null;
  report_email: string | null;
  schedule: AutoloadSchedule[];
};

class AvitoError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function avitoPost(path: string, token: string, data?: unknown) {
  return fetch(avitoHost + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}

async function autoloadToken() {
  const access = await avitoAccess();
  if (access.state !== "authenticated")
    throw new AvitoError("Добавьте действующие ключи Авито в настройках подключения.", 409);
  return access.token;
}

async function autoloadProfile(token: string): Promise<AutoloadProfile | null> {
  const response = await avitoGet("/autoload/v2/profile", token);
  if (response.status === 404) return null;
  if (response.status === 403)
    throw new AvitoError("Авито закрыл доступ к автозагрузке для этого кабинета. Проверьте доступ по тарифу.", 403);
  if (!response.ok) throw new AvitoError("Авито не вернул настройки автозагрузки.", 502);
  const profile = await response.json();
  if (typeof profile.autoload_enabled !== "boolean" || !Array.isArray(profile.schedule) ||
    (profile.feeds_data !== null && !Array.isArray(profile.feeds_data))) {
    throw new AvitoError("Авито вернул неизвестный формат настроек.", 502);
  }
  return profile;
}

async function autoloadAccount(token: string) {
  const response = await avitoGet("/core/v1/accounts/self", token);
  if (!response.ok) throw new AvitoError("Авито не подтвердил номер кабинета.", 502);
  const { id } = await response.json();
  if (!/^\d{1,22}$/.test(String(id))) throw new AvitoError("Авито вернул неизвестный номер кабинета.", 502);
  return String(id);
}

const managedName = "Разбери";
const feedKey = (account: string) => "avito/" + account + "/feed.xml";
const feedBucket = () => privileged.storage.from("warehouse");

function isManaged(feed: AutoloadFeed, account: string) {
  try {
    const url = new URL(feed.feed_url);
    return url.origin === new URL(host).origin &&
      url.pathname === "/functions/v1/warehouse" &&
      url.searchParams.get("action") === "avito-export" &&
      url.searchParams.get("account") === account &&
      /^[a-f0-9]{64}$/.test(url.searchParams.get("signature") ?? "");
  } catch {
    return false;
  }
}

async function feedSignature(account: string) {
  const encoder = new TextEncoder();
  const secret = Deno.env.get("AVITO_FEED_SIGNING_SECRET") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode("razberi-avito-feed:" + account));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function publicProfile(profile: AutoloadProfile | null, account: string) {
  const feeds = profile?.feeds_data ?? [];
  return {
    account,
    exists: !!profile,
    enabled: !!profile?.autoload_enabled,
    email: profile?.report_email ?? "",
    schedule: profile?.schedule ?? [],
    feeds: feeds.map((feed) => ({ name: feed.feed_name, managed: isManaged(feed, account) })),
  };
}

const emptyFeed = '<?xml version="1.0" encoding="UTF-8"?>\n<Ads formatVersion="3" target="Avito.ru"></Ads>';

async function managedFeed(account: string): Promise<AutoloadFeed> {
  const key = feedKey(account);
  const { error } = await feedBucket().upload(key, emptyFeed, {
    contentType: "application/xml", cacheControl: "0", upsert: false,
  });
  if (error && String(error.statusCode) !== "409" && error.name !== "Duplicate")
    throw new AvitoError("Не удалось создать отдельный XML-источник «Разбери».", 502);
  const url = new URL("/functions/v1/warehouse", host);
  url.search = new URLSearchParams({
    action: "avito-export", account, signature: await feedSignature(account),
  }).toString();
  return { feed_name: managedName, feed_url: url.href };
}

function validateSchedule(value: unknown): value is AutoloadSchedule[] {
  const inRange = (series: unknown, max: number) =>
    Array.isArray(series) && series.length > 0 && series.length <= max + 1 &&
    series.every((value) => Number.isInteger(value) && value >= 0 && value <= max);
  return Array.isArray(value) && value.length <= 24 && value.every((row) =>
    row && Number.isInteger(row.rate) && row.rate > 0 && row.rate <= 100000 &&
    inRange(row.weekdays, 6) && inRange(row.time_slots, 23)
  );
}

async function updateAutoload(token: string, account: string, current: AutoloadProfile | null, input: {
  email?: unknown; enabled?: unknown; schedule?: unknown; attach?: unknown; agreement?: unknown;
}) {
  const { email, enabled, schedule, attach, agreement } = input;
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof enabled !== "boolean" || !validateSchedule(schedule) || typeof attach !== "boolean")
    throw new AvitoError("Проверьте почту отчётов, дни, часы и лимит расписания.");
  if (!current && agreement !== true)
    throw new AvitoError("Для первого подключения подтвердите правила автозагрузки Авито.");
  const feeds = [...(current?.feeds_data ?? [])];
  if (attach && !feeds.some((feed) => isManaged(feed, account))) {
    if (feeds.some((feed) => feed.feed_name === managedName))
      throw new AvitoError("В Авито уже есть другой источник с названием «Разбери».", 409);
    feeds.push(await managedFeed(account));
  } else if (attach) {
    const index = feeds.findIndex((feed) => isManaged(feed, account));
    feeds[index] = await managedFeed(account);
  }
  const response = await avitoPost("/autoload/v2/profile", token, {
    autoload_enabled: enabled, report_email: email, schedule, feeds_data: feeds,
    ...(!current ? { agreement: true } : {}),
  });
  if (response.status === 403) throw new AvitoError("Кабинет Авито не разрешил изменить настройки автозагрузки.", 403);
  if (response.status === 400) throw new AvitoError("Авито отклонил настройки. Проверьте почту, источники и расписание.");
  if (!response.ok) throw new AvitoError("Авито не подтвердил сохранение настроек.", 502);
  return publicProfile({ autoload_enabled: enabled, report_email: email, schedule, feeds_data: feeds }, account);
}

const avitoPartId = /^P-[A-Z0-9-]{1,60}$/;
const avitoCategory = /^[a-z0-9_-]{1,180}$/i;

type CategoryNode = { name?: string; slug?: string; nested?: unknown[] };
type CategoryField = {
  tag?: string;
  label?: string;
  feed_format?: string[];
  content?: {
    required?: boolean; required_by_dependency?: boolean; dependencies?: unknown[];
    default?: { value?: string }; values?: { value?: string }[];
  }[];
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

const automaticAvitoFields = new Set(["Id", "Title", "Description", "Price", "Images", "Image", "AvitoId", "OEM"]);
type CategoryRule = { label: string; conditional: boolean; choices: string[]; suggested?: string; automatic: boolean };

function requiredCategoryFields(fields: CategoryField[], result = new Map<string, CategoryRule>()) {
  for (const field of fields) {
    if (typeof field.tag === "string" && (!field.feed_format?.length || field.feed_format.includes("xml"))) {
      const rules = field.content || [];
      const required = rules.length > 0 && rules.every((rule) => rule.required && !rule.dependencies?.length);
      if (required || rules.some((rule) => rule.required || rule.required_by_dependency)) {
        const prior = result.get(field.tag);
        const label = typeof field.label === "string" && field.label ? field.label : field.tag;
        const choices = [...new Set(rules.flatMap((rule) => (rule.values ?? []).flatMap((item) =>
          typeof item?.value === "string" ? [item.value] : []
        )))].slice(0, 100);
        const automatic = automaticAvitoFields.has(field.tag);
        const suggested = rules.length === 1 && !rules[0].dependencies?.length
          ? rules[0].default?.value || (choices.length === 1 ? choices[0] : undefined)
          : undefined;
        if (xmlName.test(field.tag)) result.set(field.tag, { label, conditional: !required && (prior?.conditional ?? true), choices, suggested, automatic });
      }
    }
    if (Array.isArray(field.children)) requiredCategoryFields(field.children, result);
  }
  return result;
}

async function withAvitoLock<T>(account: string, task: () => Promise<T>) {
  const args = { account_id: account, operation_id: crypto.randomUUID() };
  const { data, error } = await privileged.rpc("warehouse_avito_lock", { ...args, acquire: true });
  if (error) throw new AvitoError("Не удалось проверить состояние выгрузки.", 502);
  if (!data) throw new AvitoError("Другой администратор уже сохраняет настройки или выгрузку. Повторите чуть позже.", 409);
  try {
    return await task();
  } finally {
    await privileged.rpc("warehouse_avito_lock", { ...args, acquire: false });
  }
}

const xmlName = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const defaultFields = new Set(["Id", "Title", "Description", "Price", "Images", "Image", "AvitoId"]);
function xml(value: string | number) {
  return String(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

type PublishPart = {
  id: string; name: string; description?: string; price: number;
  status?: string; oem?: string;
  priceReview?: { status: string; amount: number };
  photos: { id: string; provider: string }[];
};

async function prepareFeed(token: string, account: string, input: {
  ids?: unknown; category?: unknown; values?: unknown;
}) {
  const { ids, category, values } = input;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 ||
    !ids.every((id) => typeof id === "string" && avitoPartId.test(id)) ||
    typeof category !== "string" || !avitoCategory.test(category) ||
    !values || typeof values !== "object" || Array.isArray(values))
    throw new AvitoError("Отметьте до 20 деталей и выберите конечную категорию Авито.");
  const configured = await autoloadProfile(token);
  const feeds = configured?.feeds_data ?? [];
  if (!feeds.some((feed) => isManaged(feed, account)))
    throw new AvitoError("Сначала подключите источник «Разбери» в настройках интеграции.", 409);

  const [rulesResponse, catalog, oldFeed] = await Promise.all([
    avitoGet("/autoload/v1/user-docs/node/" + encodeURIComponent(category) + "/fields", token),
    privileged.from("warehouse_catalog").select("parts").eq("singleton", true).single(),
    feedBucket().download(feedKey(account)),
  ]);
  if (!rulesResponse.ok) throw new AvitoError("Не удалось получить правила выбранной категории.", 502);
  if (catalog.error || oldFeed.error || !oldFeed.data)
    throw new AvitoError("Не удалось прочитать склад или текущий источник «Разбери».", 502);
  const data = await rulesResponse.json();
  if (!Array.isArray(data.fields)) throw new AvitoError("Авито не вернул поля категории.", 502);
  const allowed = requiredCategoryFields(data.fields);
  const provided = Object.fromEntries(Object.entries(values).map(([tag, value]) => {
    if (!xmlName.test(tag) || defaultFields.has(tag) || !allowed.has(tag) ||
      typeof value !== "string" || value.length > 800)
      throw new AvitoError("Получено недопустимое поле категории Авито.");
    return [tag, value.trim()];
  }));

  const stored = catalog.data.parts as Record<string, PublishPart>;
  const parts = [...new Set<string>(ids)].map((id) => {
    const part = stored[id];
    if (!part || part.status !== "В наличии" || !Number.isFinite(part.price) || !(part.price > 0) ||
      part.priceReview?.status !== "approved" || part.priceReview.amount !== part.price ||
      !part.description?.trim() || !part.photos?.length)
      throw new AvitoError(id + " — проверьте наличие, согласованную цену, описание и фото.");
    if (part.photos.some((photo) => photo.provider === "yandex" || !/^[a-f0-9-]{32,36}$/i.test(photo.id)))
      throw new AvitoError(id + " — для автозагрузки снимки должны находиться в закрытом хранилище Supabase. Загрузите их в карточку заново.");
    for (const [tag, rule] of allowed) {
      if (!rule.conditional && !defaultFields.has(tag) && !provided[tag] &&
        !(tag === "OEM" && part.oem?.trim()))
        throw new AvitoError(id + " — заполните поле «" + rule.label + "».");
    }
    return part;
  });

  const oldXml = await oldFeed.data.text();
  const entries = new Map<string, string>();
  for (const fragment of oldXml.matchAll(/<Ad><Id>(P-[A-Z0-9-]{1,60})<\/Id>[\s\S]*?<\/Ad>/g)) {
    const previous = stored[fragment[1]];
    if (previous?.status === "В наличии" && previous.priceReview?.status === "approved" &&
      fragment[0].includes("<Price>" + previous.price + "</Price>"))
      entries.set(fragment[1], fragment[0]);
  }

  const photoIds = [...new Set(parts.flatMap((part) => part.photos.slice(0, 10).map((photo) => photo.id)))];
  const links = await feedBucket().createSignedUrls(photoIds, 365 * 86400);
  if (links.error || links.data?.length !== photoIds.length || links.data.some((link) => !link.path || !link.signedUrl))
    throw new AvitoError("Не удалось подготовить ссылки на фотографии для Авито.", 502);
  const photoLinks = new Map(links.data.map((link) => [link.path, link.signedUrl || ""]));
  const tag = (name: string, value: string | number) => "<" + name + ">" + xml(value) + "</" + name + ">";
  for (const part of parts) {
    const extra = { ...provided };
    if (allowed.has("OEM") && part.oem?.trim()) extra.OEM = part.oem.trim();
    const fields = Object.entries(extra).filter(([, value]) => value).map(([name, value]) => tag(name, value)).join("");
    const photos = part.photos.slice(0, 10).map((photo) =>
      '<Image url="' + xml(photoLinks.get(photo.id)!) + '"/>').join("");
    entries.set(part.id, "<Ad>" + tag("Id", part.id) + tag("Title", part.name) +
      tag("Description", part.description!) + tag("Price", part.price) +
      fields + "<Images>" + photos + "</Images></Ad>");
  }
  const feed = '<?xml version="1.0" encoding="UTF-8"?>\n<Ads formatVersion="3" target="Avito.ru">\n' +
    [...entries.values()].join("\n") + "\n</Ads>";
  const { error } = await feedBucket().upload(feedKey(account), feed, {
    contentType: "application/xml", cacheControl: "0", upsert: true,
  });
  if (error) throw new AvitoError("Не удалось записать подготовленный источник.", 502);
  return { added: parts.length, total: entries.size };
}

async function avitoExport(url: URL) {
  const account = url.searchParams.get("account") ?? "";
  const signature = url.searchParams.get("signature") ?? "";
  if (!/^\d{1,22}$/.test(account) || !/^[a-f0-9]{64}$/.test(signature))
    return new Response(null, { status: 404 });
  const expected = await feedSignature(account);
  let difference = 0;
  for (let index = 0; index < expected.length; index++)
    difference |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
  if (difference) return new Response(null, { status: 404 });

  const [file, result] = await Promise.all([
    feedBucket().download(feedKey(account)),
    privileged.from("warehouse_catalog").select("parts").eq("singleton", true).single(),
  ]);
  if (file.error || !file.data || result.error)
    return new Response(null, { status: 503 });
  const contents = await file.data.text();
  const valid: string[] = [];
  for (const entry of contents.matchAll(/<Ad><Id>(P-[A-Z0-9-]{1,60})<\/Id>[\s\S]*?<Price>([0-9.]+)<\/Price>[\s\S]*?<\/Ad>/g)) {
    const part = result.data.parts[entry[1]] as PublishPart | undefined;
    if (part?.status === "В наличии" && part.price === Number(entry[2]) &&
      part.priceReview?.status === "approved" && part.priceReview.amount === part.price)
      valid.push(entry[0]);
  }
  const output = '<?xml version="1.0" encoding="UTF-8"?>\n<Ads formatVersion="3" target="Avito.ru">\n' +
    valid.join("\n") + "\n</Ads>";
  return new Response(output, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" } });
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
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  if (action === "avito-export" && ["GET", "HEAD"].includes(request.method)) {
    try {
      const response = await avitoExport(url);
      return request.method === "HEAD" ? new Response(null, response) : response;
    } catch {
      return new Response(null, { status: 503 });
    }
  }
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

    if (action === "avito-profile" && ["GET", "POST"].includes(request.method)) {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const token = await autoloadToken();
      if (request.method === "GET") {
        const [configured, account] = await Promise.all([autoloadProfile(token), autoloadAccount(token)]);
        return json(publicProfile(configured, account));
      }
      const [input, account] = await Promise.all([request.json(), autoloadAccount(token)]);
      return json(await withAvitoLock(account, async () =>
        updateAutoload(token, account, await autoloadProfile(token), input)));
    }

    if (["avito-prepare-feed", "avito-start-upload"].includes(action ?? "") && request.method === "POST") {
      if (profile.role !== "admin") return json({ error: "Требуются права администратора" }, 403);
      const input = await request.json();
      const token = await autoloadToken();
      const account = await autoloadAccount(token);
      return json(await withAvitoLock(account, async () => {
        if (action === "avito-prepare-feed") return prepareFeed(token, account, input);
        if (input?.confirm !== true) throw new AvitoError("Подтвердите запуск автозагрузки.");
        const configured = await autoloadProfile(token);
        const feeds = configured?.feeds_data ?? [];
        if (feeds.length !== 1 || !isManaged(feeds[0], account))
          throw new AvitoError("Запуск из склада доступен, когда «Разбери» — единственный источник профиля. Авито запускает все источники сразу.", 409);
        const [file, catalog] = await Promise.all([
          feedBucket().download(feedKey(account)),
          privileged.from("warehouse_catalog").select("parts").eq("singleton", true).single(),
        ]);
        if (file.error || !file.data || catalog.error)
          throw new AvitoError("Не удалось проверить источник перед запуском.", 502);
        const contents = await file.data.text();
        const entries = [...contents.matchAll(/<Ad><Id>(P-[A-Z0-9-]{1,60})<\/Id>[\s\S]*?<Price>([0-9.]+)<\/Price>[\s\S]*?<\/Ad>/g)];
        if (!entries.length) throw new AvitoError("Сначала подготовьте хотя бы одно объявление в каталоге.", 409);
        for (const [, id, price] of entries) {
          const saved = catalog.data.parts[id] as PublishPart | undefined;
          if (!saved || saved.status !== "В наличии" || saved.price !== Number(price) ||
            saved.priceReview?.status !== "approved" || saved.priceReview.amount !== saved.price)
            throw new AvitoError(id + " — данные изменились. Обновите источник перед запуском.", 409);
        }
        const result = await avitoPost("/autoload/v1/upload", token);
        if (result.status === 429) throw new AvitoError("Авито ограничил частоту запусков. Повторите через час.", 429);
        if (!result.ok) throw new AvitoError("Авито не подтвердил запуск. Проверьте доступ и состояние автозагрузки.", 502);
        return { started: true };
      }));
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
  } catch (error) {
    if (error instanceof AvitoError) return json({ error: error.message }, error.status);
    return json({ error: "Облачная операция не завершилась. Повторите попытку." }, 502);
  }
});
