import { createClient } from "npm:@supabase/supabase-js@2";

const site = Deno.env.get("WAREHOUSE_ORIGIN") ??
  "https://evgeniygorbachev-glitch.github.io";
const mediaToken = Deno.env.get("YANDEX_DISK_TOKEN");
const diskFolder = Deno.env.get("YANDEX_DISK_FOLDER") ?? "/Razberi";
const host = Deno.env.get("SUPABASE_URL")!;
const privileged = createClient(host, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const filename = /^[0-9a-f-]{36}$/;
const mediaTypes = ["image/jpeg", "image/png", "image/webp"];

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
