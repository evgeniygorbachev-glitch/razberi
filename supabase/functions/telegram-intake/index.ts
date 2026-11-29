import { createClient } from "npm:@supabase/supabase-js@2";

const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");
const site =
  Deno.env.get("WAREHOUSE_SITE_URL") ??
  "https://evgeniygorbachev-glitch.github.io/razberi/";
const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const maxPhotos = 6;
const maxPhotoSize = 5 * 1024 * 1024;
const steps = [
  "photos",
  "name",
  "oem",
  "location",
  "price",
  "condition",
  "description",
  "confirm",
] as const;
type Step = (typeof steps)[number];
type Draft = {
  id: string;
  step: Step;
  photos: string[];
  name?: string;
  oem?: string;
  location?: string;
  price?: number;
  condition?: string;
  description?: string;
};
type Reply = { text: string; link?: string; buttons?: string[] };
type Message = {
  chat?: { id?: number; type?: string };
  from?: { id?: number };
  text?: string;
  photo?: { file_id?: string; file_size?: number }[];
};
type Link = {
  draft: Draft | null;
  last_update: number;
  last_reply: Reply | null;
  warehouse_users: { enabled: boolean };
};

const prompts: Record<Step, string> = {
  photos:
    "Пришлите до 6 фотографий детали как фото, до 5 МБ каждое. Затем нажмите «Фото добавлены».",
  name: "Введите название детали.",
  oem: "Введите OEM-номер или нажмите «Пропустить».",
  location: "Укажите полку или другое место хранения.",
  price: "Введите цену в рублях. Введите 0, если цена пока неизвестна.",
  condition: "Опишите состояние и дефекты или нажмите «Пропустить».",
  description: "Введите описание для покупателя или нажмите «Пропустить».",
  confirm: "Проверьте черновик и нажмите «Сохранить деталь».",
};

async function telegram(method: string, payload: Record<string, unknown>) {
  const response = await fetch(
    "https://api.telegram.org/bot" + token + "/" + method,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    },
  );
  const result = await response.json();
  if (!response.ok || !result.ok) throw Error("Telegram API: " + method);
  return result.result;
}

async function send(chat: number, reply: Reply) {
  const replyMarkup = reply.link
    ? {
        inline_keyboard: [
          [{ text: "Открыть карточку и печать", url: reply.link }],
        ],
      }
    : reply.buttons?.length
      ? {
          keyboard: [reply.buttons.map((text) => ({ text }))],
          resize_keyboard: true,
          one_time_keyboard: true,
        }
      : { remove_keyboard: true };
  await telegram("sendMessage", {
    chat_id: chat,
    text: reply.text,
    reply_markup: replyMarkup,
  });
}

function stepReply(draft: Draft, prefix = ""): Reply {
  const buttons =
    draft.step === "photos"
      ? ["Фото добавлены"]
      : ["oem", "condition", "description"].includes(draft.step)
        ? ["Пропустить"]
        : draft.step === "confirm"
          ? ["Сохранить деталь"]
          : [];
  const summary =
    draft.step === "confirm"
      ? [
          draft.name,
          "OEM — " + (draft.oem || "не указан"),
          "Место — " + draft.location,
          "Цена — " +
            (draft.price ? draft.price + " ₽, на согласование" : "не указана"),
          "Фото — " + draft.photos.length,
          draft.condition && "Состояние — " + draft.condition,
          draft.description && "Описание — " + draft.description,
        ]
          .filter(Boolean)
          .join("\n") + "\n\n"
      : "";
  return {
    text: prefix + summary + prompts[draft.step] + "\nОтмена — /cancel.",
    buttons,
  };
}

function advance(draft: Draft, message: Message): Reply {
  const value = message.text?.trim() || "";
  const skip = value === "Пропустить" || value === "/skip";
  if (draft.step === "photos") {
    if (value === "Фото добавлены" || value === "/done") {
      if (!draft.photos.length)
        return stepReply(draft, "Добавьте хотя бы одну фотографию.\n");
    } else {
      const file = message.photo
        ?.filter(
          (photo) => photo.file_id && (photo.file_size ?? 0) <= maxPhotoSize,
        )
        .at(-1);
      if (!file?.file_id) return stepReply(draft);
      if (draft.photos.includes(file.file_id))
        return stepReply(draft, "Это фото уже в черновике.\n");
      if (draft.photos.length === maxPhotos)
        return stepReply(draft, "Достигнут лимит в 6 фото.\n");
      draft.photos.push(file.file_id);
      return stepReply(
        draft,
        "Фото добавлено — " + draft.photos.length + ".\n",
      );
    }
  } else if (draft.step === "price") {
    const amount = value.replace(/[ \u00a0\u202f]/g, "").replace(",", ".");
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(amount) || Number(amount) > 999999999)
      return stepReply(
        draft,
        "Укажите сумму в рублях, например 1500 или 1500,50.\n",
      );
    draft.price = Number(amount);
  } else if (draft.step !== "confirm") {
    const { step } = draft;
    const limit =
      step === "description" ? 1200 : step === "condition" ? 300 : 180;
    const optional =
      step === "oem" || step === "condition" || step === "description";
    if (skip && optional) draft[step] = "";
    else if (!value || skip || value.startsWith("/") || value.length > limit)
      return stepReply(draft, "Введите текст до " + limit + " знаков.\n");
    else draft[step] = value;
  } else {
    return stepReply(draft);
  }
  draft.step = steps[steps.indexOf(draft.step) + 1];
  return stepReply(draft);
}

async function uploadPhotos(draft: Draft) {
  const uploaded = [];
  for (const [index, fileId] of draft.photos.entries()) {
    const { file_path: path, file_size: size } = await telegram("getFile", {
      file_id: fileId,
    });
    if (
      typeof path !== "string" ||
      (size ?? 0) > maxPhotoSize ||
      !/^[a-zA-Z0-9_/-]+\.jpg$/i.test(path)
    )
      throw Error("Unsupported Telegram photo");
    const photo = await fetch(
      "https://api.telegram.org/file/bot" + token + "/" + path,
      {
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!photo.ok || !photo.body) throw Error("Telegram photo download");
    const reader = photo.body.getReader();
    const bytes = new Uint8Array(maxPhotoSize);
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > maxPhotoSize) {
        await reader.cancel();
        throw Error("Telegram photo exceeds size limit");
      }
      bytes.set(value, length);
      length += value.length;
    }
    if (length < 3 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255)
      throw Error("Invalid JPEG");
    // The same draft and file use the same storage key on a retried save.
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(draft.id + ":" + fileId),
    );
    const id = Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const type = "image/jpeg";
    const { error } = await db.storage
      .from("warehouse")
      .upload(id, bytes.subarray(0, length), {
        contentType: type,
        upsert: true,
      });
    if (error) throw Error("Warehouse photo upload");
    uploaded.push({
      id,
      type,
      name: "Фото " + (index + 1) + ".jpg",
      provider: "supabase",
    });
  }
  return uploaded;
}

async function savePart(
  chat: number,
  eventId: number,
  link: Link,
  draft: Draft,
) {
  const detail = new URL(site);
  detail.searchParams.set("part", draft.id);
  const reply: Reply = {
    text:
      "Деталь сохранена — " +
      draft.id +
      "." +
      (draft.price ? "\nЦена отправлена на согласование." : "") +
      "\nЧтобы добавить ещё одну, нажмите /new.",
    link: detail.href,
  };
  const timestamp = Date.now();
  const part = {
    id: draft.id,
    name: draft.name,
    price: draft.price,
    oem: draft.oem,
    location: draft.location,
    condition: draft.condition,
    description: draft.description,
    createdAt: timestamp,
    updatedAt: timestamp,
    status: "В наличии",
    photos: await uploadPhotos(draft),
    sale: null,
    priceCheckedAt: null,
    donorId: "",
    donor: "",
    fitment: "",
    cross: "",
    source: "",
    note: "",
  };
  const { data, error } = await db.rpc("warehouse_telegram_save", {
    chat,
    previous_update: link.last_update,
    event_id: eventId,
    part,
    reply,
  });
  if (error) throw Error("Warehouse part save");
  if (data) await send(chat, reply);
}

async function processMessage(eventId: number, message: Message, chat: number) {
  const text = message.text?.trim() || "";
  const code = text.match(/^\/(?:start|link) ([0-9a-f]{32})$/)?.[1];
  if (code) {
    const { data, error } = await db.rpc("warehouse_telegram_link", {
      chat,
      token: code,
    });
    if (error) throw Error("Warehouse Telegram link");
    const linked = data || (await readLink(chat))?.warehouse_users.enabled;
    await send(
      chat,
      linked
        ? {
            text: "Telegram привязан к складу. Нажмите «Новая запчасть».",
            buttons: ["Новая запчасть"],
          }
        : {
            text: "Код истёк или уже использован. Получите новый в личном кабинете склада.",
          },
    );
    return;
  }
  const link = await readLink(chat);
  if (!link?.warehouse_users.enabled) {
    await send(chat, {
      text: "Откройте личный кабинет склада → Telegram → «Получить код», затем отправьте сюда команду привязки.",
    });
    return;
  }
  if (link.last_update === eventId) {
    if (link.last_reply) await send(chat, link.last_reply);
    return;
  }
  let { draft } = link;
  let reply: Reply;
  if (text === "/cancel") {
    draft = null;
    reply = { text: "Черновик отменён.", buttons: ["Новая запчасть"] };
  } else if (
    draft?.step === "confirm" &&
    (text === "Сохранить деталь" || text === "/save")
  ) {
    await savePart(chat, eventId, link, draft);
    return;
  } else if (text === "/new" || text === "Новая запчасть") {
    if (draft) {
      reply = stepReply(
        draft,
        "У вас уже есть черновик. Продолжите его или отправьте /cancel.\n",
      );
    } else {
      draft = {
        id:
          "P-" +
          crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase(),
        step: "photos",
        photos: [],
      };
      reply = stepReply(draft);
    }
  } else {
    reply = draft
      ? advance(draft, message)
      : {
          text: "Нажмите «Новая запчасть», чтобы начать.",
          buttons: ["Новая запчасть"],
        };
  }
  const { data, error } = await db
    .from("warehouse_telegram")
    .update({ draft, last_update: eventId, last_reply: reply })
    .eq("telegram_id", chat)
    .eq("last_update", link.last_update)
    .select("user_id")
    .maybeSingle();
  if (error) throw Error("Warehouse draft update");
  if (data) await send(chat, reply);
}

async function readLink(chat: number) {
  const { data, error } = await db
    .from("warehouse_telegram")
    .select("draft,last_update,last_reply,warehouse_users!inner(enabled)")
    .eq("telegram_id", chat)
    .maybeSingle();
  if (error) throw Error("Warehouse Telegram status");
  return data as Link | null;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!token || !webhookSecret) return new Response(null, { status: 503 });
  if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== webhookSecret)
    return new Response(null, { status: 401 });

  try {
    const update = await request.json();
    const message: Message | undefined = update.message;
    const chat = message?.chat?.id;
    if (
      message &&
      message.chat?.type === "private" &&
      typeof chat === "number" &&
      chat > 0 &&
      Number.isSafeInteger(chat) &&
      chat === message.from?.id &&
      Number.isSafeInteger(update.update_id)
    ) {
      await processMessage(update.update_id, message, chat);
    }
    return new Response(null, { status: 200 });
  } catch {
    // Telegram retries non-2xx deliveries. Never log chat text or Telegram file URLs.
    return new Response(null, { status: 502 });
  }
});
