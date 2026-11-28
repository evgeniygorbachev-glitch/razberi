import "./style.css";
import QRCode from "qrcode";
import JSZip from "jszip";
import { all, write, remove } from "./db.js";
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const money = (n) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(n || 0);
const statuses = ["В наличии", "В резерве", "Продана"];
let parts = [],
  photoDraft = [],
  active = null,
  urls = [];
const url = (b) => {
  const u = URL.createObjectURL(b);
  urls.push(u);
  return u;
};
const notify = (t) => {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.role = "status";
  el.textContent = t;
  document.body.append(el);
  setTimeout(() => el.remove(), 6000);
};
async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    console.error(e);
    notify("Не удалось выполнить действие: " + e.message);
  }
}
function download(blob, name) {
  const u = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 30000);
}
$("#app").innerHTML =
  `<header><div class="brand"><span class="logo">Р</span>разбери</div><span class="local">Ваш локальный склад</span></header><main><div class="heading"><div><h1>Запчасти на складе</h1><p class="muted">Каждая деталь — на своём месте.</p></div><button class="primary" id="add">＋ Добавить запчасть</button></div><div class="stats" id="stats"></div><div class="notice"><span><b>База хранится только в этом браузере.</b><br>Сохраняйте копию с фотографиями на Диск, чтобы не потерять склад при очистке браузера.</span><button id="backup">Скачать резервную копию</button></div><div class="toolbar"><input class="search" id="search" aria-label="Поиск запчастей" placeholder="Название, OEM, кросс-номер или полка"><select id="status" aria-label="Статус"><option value="">Все статусы</option>${statuses.map((s) => `<option>${s}</option>`).join("")}</select><select id="sort" aria-label="Сортировка"><option value="new">Сначала новые</option><option value="name">По названию</option><option value="price">По цене</option></select></div><div class="tools"><button id="restore">Восстановить из копии</button><button id="csv">Экспорт таблицы</button><span class="hint backup-date" id="backup-date"></span></div><p id="count" class="muted"></p><div id="grid" class="grid"></div><p class="footer">Разбери · версия 0.1 · Фото и данные не отправляются на сервер. Экспорт таблицы не является готовой автозагрузкой Авито.</p></main><dialog id="editor"></dialog><dialog id="detail"></dialog><input type="file" id="restore-file" accept=".zip" hidden><div id="print-area"></div>`;
function render() {
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  const available = parts.filter((p) => p.status === "В наличии");
  $("#stats").innerHTML =
    `<div class="stat"><strong>${parts.length}</strong><span>Всего деталей</span></div><div class="stat"><strong>${available.length}</strong><span>В наличии</span></div><div class="stat"><strong>${money(available.reduce((s, p) => s + p.price, 0))}</strong><span>Стоимость в наличии</span></div>`;
  const q = $("#search").value.toLocaleLowerCase().trim(),
    st = $("#status").value;
  let list = parts.filter(
    (p) =>
      (!st || p.status === st) &&
      (!q ||
        [p.name, p.id, p.oem, p.cross, p.fitment, p.donor, p.location]
          .join(" ")
          .toLocaleLowerCase()
          .includes(q)),
  );
  list.sort(
    $("#sort").value === "name"
      ? (a, b) => a.name.localeCompare(b.name, "ru")
      : $("#sort").value === "price"
        ? (a, b) => a.price - b.price
        : (a, b) => b.createdAt - a.createdAt,
  );
  $("#count").textContent = `Показано ${list.length} из ${parts.length}`;
  $("#grid").innerHTML = list.length
    ? list
        .map(
          (p) =>
            `<button class="card" data-id="${esc(p.id)}" aria-label="Открыть ${esc(p.name)}"><div class="cover">${p.photos.length ? `<img src="${url(p.photos[0].blob)}" alt="${esc(p.name)}" loading="lazy">` : '<span class="no-photo"><b>▧</b>Нет фотографии</span>'}</div><div class="card-body"><div class="card-top"><span class="muted">${esc(p.id)}</span><span class="badge ${p.status === "Продана" ? "sold" : p.status === "В резерве" ? "reserve" : ""}">${esc(p.status)}</span></div><h3>${esc(p.name)}</h3><p>${esc(p.donor || "Автомобиль не указан")}</p><p>OEM: ${esc(p.oem || "—")}</p><div class="card-bottom"><span class="price">${money(p.price)}</span><span class="hint">${esc(p.location || "Нет места")}</span></div></div></button>`,
        )
        .join("")
    : `<div class="empty"><h2>${parts.length ? "Ничего не найдено" : "Начните с первой детали"}</h2><p>${parts.length ? "Попробуйте другой номер или измените фильтр." : "Добавьте фотографию, номер и место хранения. Всё нужное для продажи будет в одной карточке."}</p>${!parts.length ? '<button class="primary" id="first">＋ Добавить запчасть</button>' : ""}</div>`;
  $("#first")?.addEventListener("click", () => edit());
  document
    .querySelectorAll(".card")
    .forEach((b) => (b.onclick = () => show(b.dataset.id)));
  $("#backup-date").textContent = localStorage.getItem("razberi-backup")
    ? "Последняя копия: " + localStorage.getItem("razberi-backup")
    : "";
}
const field = (label, name, value = "", type = "text") =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${name === "name" ? 'required maxlength="180"' : ""} ${type === "number" ? 'min="0" max="999999999" step="0.01"' : ""}></label>`;
function edit(p) {
  active = p || null;
  photoDraft = p ? [...p.photos] : [];
  $("#detail").close();
  $("#editor").innerHTML =
    `<form id="part-form"><div class="dialog-head"><h2>${p ? "Редактировать деталь" : "Новая запчасть"}</h2><button type="button" data-close aria-label="Закрыть">✕</button></div><div class="dialog-body"><div class="form-grid">${field("Название *", "name", p?.name)}${field("Цена, ₽", "price", p?.price ?? 0, "number")}${field("Автомобиль-донор", "donor", p?.donor)}${field("OEM-номер", "oem", p?.oem)}${field("Место хранения", "location", p?.location)}<label>Статус<select name="status">${statuses.map((s) => `<option ${p?.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label><label class="wide">Применимость<textarea name="fitment" placeholder="Модель, кузов, годы, двигатель и ограничения">${esc(p?.fitment)}</textarea></label><label class="wide">Кросс-номера<textarea name="cross" placeholder="По одному номеру на строку">${esc(p?.cross)}</textarea></label>${field("Источник применимости / кроссов", "source", p?.source)}${field("Состояние и дефекты", "condition", p?.condition)}<div class="wide"><h3 class="section-title">Фотографии</h3><p class="hint">JPEG, PNG или WebP, до 15 МБ на фото. Первая фотография — главная.</p><input id="photos-input" type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="Добавить фотографии"><div class="photos" id="photos-preview"></div></div><label class="wide">Описание для покупателя<textarea name="description" rows="6">${esc(p?.description)}</textarea></label><div class="wide"><button type="button" id="generate">Составить из полей карточки</button><p class="hint">Только введённые сведения. Текст можно отредактировать перед публикацией.</p></div><label class="wide">Внутренняя заметка<textarea name="note">${esc(p?.note)}</textarea></label></div></div><div class="dialog-actions"><button type="button" data-close>Отмена</button><button class="primary" type="submit">Сохранить деталь</button></div></form>`;
  $("#editor")
    .querySelectorAll("[data-close]")
    .forEach((b) => (b.onclick = () => $("#editor").close()));
  $("#photos-input").onchange = (e) =>
    guarded(async () => {
      const input = e.target,
        files = [...input.files];
      input.disabled = true;
      $("#part-form [type=submit]").disabled = true;
      try {
        for (const f of files) {
          if (
            !["image/jpeg", "image/png", "image/webp"].includes(f.type) ||
            f.size > 15 * 1024 * 1024
          )
            throw Error("Нужны JPEG, PNG или WebP размером до 15 МБ");
          const bitmap = await createImageBitmap(f);
          bitmap.close();
          photoDraft.push({ name: f.name, blob: f });
        }
        preview();
      } finally {
        input.disabled = false;
        $("#part-form [type=submit]").disabled = false;
        input.value = "";
      }
    });
  $("#generate").onclick = () => {
    const f = $("#part-form"),
      d = new FormData(f);
    if (
      f.description.value &&
      !confirm("Заменить текущее описание текстом из карточки?")
    )
      return;
    f.description.value = [
      d.get("name"),
      d.get("oem") && `Оригинальный номер: ${d.get("oem")}`,
      d.get("donor") && `Автомобиль-донор: ${d.get("donor")}`,
      d.get("condition") && `Состояние и дефекты: ${d.get("condition")}`,
      d.get("fitment") && `Указанная применимость: ${d.get("fitment")}`,
      d.get("cross") && `Кросс-номера: ${d.get("cross")}`,
    ]
      .filter(Boolean)
      .join("\n");
  };
  $("#part-form").onsubmit = (e) => {
    e.preventDefault();
    guarded(async () => {
      const d = Object.fromEntries(new FormData(e.target)),
        button = e.submitter;
      d.name = d.name.trim();
      if (!d.name) throw Error("Укажите название");
      d.price = Number(d.price);
      if (!Number.isFinite(d.price) || d.price < 0)
        throw Error("Некорректная цена");
      button.disabled = true;
      try {
        await write([
          {
            ...d,
            id: p?.id || "P-" + crypto.randomUUID().slice(0, 8).toUpperCase(),
            createdAt: p?.createdAt || Date.now(),
            updatedAt: Date.now(),
            photos: photoDraft,
          },
        ]);
        parts = await all();
        $("#editor").close();
        render();
        notify("Деталь сохранена");
      } finally {
        button.disabled = false;
      }
    });
  };
  preview();
  $("#editor").showModal();
}
function preview() {
  $("#photos-preview").innerHTML = photoDraft
    .map(
      (p, i) =>
        `<div class="thumb"><img src="${url(p.blob)}" alt="Фото ${i + 1}"><button type="button" data-main="${i}">${i === 0 ? "Главное" : "Сделать главным"}</button><button type="button" data-remove="${i}">Удалить</button></div>`,
    )
    .join("");
  $("#photos-preview")
    .querySelectorAll("[data-remove]")
    .forEach(
      (b) =>
        (b.onclick = () => {
          photoDraft.splice(+b.dataset.remove, 1);
          preview();
        }),
    );
  $("#photos-preview")
    .querySelectorAll("[data-main]")
    .forEach(
      (b) =>
        (b.onclick = () => {
          photoDraft.unshift(photoDraft.splice(+b.dataset.main, 1)[0]);
          preview();
        }),
    );
}
function show(id) {
  const p = parts.find((p) => p.id === id);
  if (!p) return;
  active = p;
  const entries = [
    ["Статус", p.status],
    ["OEM", p.oem],
    ["Донор", p.donor],
    ["Место", p.location],
    ["Состояние", p.condition],
    ["Применимость", p.fitment],
    ["Кросс-номера", p.cross],
    ["Источник", p.source],
  ];
  $("#detail").innerHTML =
    `<div class="dialog-head"><div><span class="hint">${esc(p.id)}</span><h2>${esc(p.name)}</h2></div><button id="close-detail" aria-label="Закрыть">✕</button></div><div class="dialog-body"><div class="detail-layout"><div>${p.photos.length ? `<img class="hero-photo" id="hero-photo" src="${url(p.photos[0].blob)}" alt="${esc(p.name)}"><div class="photos">${p.photos.map((ph, i) => `<button class="thumb" data-photo="${i}" aria-label="Посмотреть фото ${i + 1}"><img src="${url(ph.blob)}" alt="Фото ${i + 1}"></button>`).join("")}</div>` : '<div class="cover no-photo">Фотографии пока не добавлены</div>'}<button id="label">Печать QR-этикетки</button><p class="hint">QR содержит складской номер. Используйте сканер, чтобы ввести его в поиск.</p></div><div><strong class="price">${money(p.price)}</strong><dl>${entries.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v || "—")}</dd>`).join("")}</dl></div></div><h3>Описание для покупателя</h3><div class="description">${esc(p.description || "Описание пока не заполнено.")}</div><button id="copy" style="margin-top:16px">Скопировать описание</button>${p.note ? `<h3>Внутренняя заметка</h3><div class="description">${esc(p.note)}</div>` : ""}</div><div class="dialog-actions"><button class="danger" id="delete">Удалить деталь</button><button class="primary" id="edit">Редактировать</button></div>`;
  $("#close-detail").onclick = () => $("#detail").close();
  $("#edit").onclick = () => edit(p);
  $("#delete").onclick = () =>
    guarded(async () => {
      if (!confirm(`Удалить «${p.name}» вместе с фотографиями?`)) return;
      await remove(p.id);
      parts = await all();
      $("#detail").close();
      render();
      notify("Деталь удалена");
    });
  $("#copy").onclick = () =>
    guarded(async () => {
      await navigator.clipboard.writeText(p.description || "");
      notify("Описание скопировано");
    });
  $("#detail")
    .querySelectorAll("[data-photo]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          ($("#hero-photo").src = url(p.photos[+b.dataset.photo].blob))),
    );
  $("#label").onclick = () =>
    guarded(async () => {
      const data = await QRCode.toDataURL(p.id, { width: 240, margin: 2 });
      $("#print-area").innerHTML =
        `<img src="${data}" alt="QR"><h2>${esc(p.name)}</h2><p>${esc(p.id)}</p><p>OEM: ${esc(p.oem || "—")}</p><p>Место: ${esc(p.location || "—")}</p>`;
      await $("#print-area img").decode();
      $("#detail").close();
      window.print();
    });
  $("#detail").showModal();
}
$("#add").onclick = () => edit();
["search", "status", "sort"].forEach((id) =>
  $("#" + id).addEventListener(id === "search" ? "input" : "change", render),
);
$("#backup").onclick = () =>
  guarded(async () => {
    const button = $("#backup");
    button.disabled = true;
    try {
      const zip = new JSZip(),
        records = [];
      for (const p of parts) {
        const photos = [];
        for (let i = 0; i < p.photos.length; i++) {
          const ph = p.photos[i],
            path = `photos/${p.id}/${i}`;
          zip.file(path, await ph.blob.arrayBuffer());
          photos.push({ path, name: ph.name, type: ph.blob.type });
        }
        records.push({ ...p, photos });
      }
      zip.file(
        "catalog.json",
        JSON.stringify(
          { format: "razberi", version: 1, parts: records },
          null,
          2,
        ),
      );
      download(
        await zip.generateAsync({ type: "blob" }),
        `razberi-${new Date().toISOString().slice(0, 10)}.zip`,
      );
      localStorage.setItem(
        "razberi-backup",
        new Date().toLocaleString("ru-RU"),
      );
      render();
      notify("Копия подготовлена. Сохраните скачанный ZIP на Диск.");
    } finally {
      button.disabled = false;
    }
  });
$("#restore").onclick = () => $("#restore-file").click();
$("#restore-file").onchange = (e) =>
  guarded(async () => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const zip = await JSZip.loadAsync(file);
    if (!zip.file("catalog.json")) throw Error("В архиве нет catalog.json");
    const data = JSON.parse(await zip.file("catalog.json").async("string"));
    if (
      data.format !== "razberi" ||
      data.version !== 1 ||
      !Array.isArray(data.parts)
    )
      throw Error("Неподдерживаемый формат копии");
    const records = [],
      ids = new Set();
    for (const p of data.parts) {
      if (
        typeof p.id !== "string" ||
        !/^P-[A-Z0-9-]+$/.test(p.id) ||
        ids.has(p.id) ||
        typeof p.name !== "string" ||
        !p.name.trim() ||
        !statuses.includes(p.status) ||
        !Number.isFinite(p.price) ||
        p.price < 0 ||
        !Number.isFinite(p.createdAt) ||
        !Array.isArray(p.photos)
      )
        throw Error("Повреждённая карточка в архиве");
      ids.add(p.id);
      const clean = {
        id: p.id,
        name: p.name,
        price: p.price,
        status: p.status,
        createdAt: p.createdAt,
        updatedAt: Date.now(),
        photos: [],
      };
      for (const key of [
        "donor",
        "oem",
        "location",
        "fitment",
        "cross",
        "source",
        "condition",
        "description",
        "note",
      ]) {
        if (p[key] !== undefined && typeof p[key] !== "string")
          throw Error("Некорректные поля карточки");
        clean[key] = p[key] || "";
      }
      for (const ph of p.photos) {
        if (
          typeof ph.path !== "string" ||
          !["image/jpeg", "image/png", "image/webp"].includes(ph.type) ||
          !zip.file(ph.path)
        )
          throw Error("Не найдена фотография в архиве");
        const raw = await zip.file(ph.path).async("uint8array"),
          blob = new Blob([raw], { type: ph.type });
        if (blob.size > 15 * 1024 * 1024) throw Error("Фото больше 15 МБ");
        const image = await createImageBitmap(blob);
        image.close();
        clean.photos.push({ name: String(ph.name || "photo"), blob });
      }
      records.push(clean);
    }
    if (
      !confirm(
        `Восстановить ${records.length} деталей? Текущая база (${parts.length} деталей) будет заменена. Сначала сохраните её копию.`,
      )
    )
      return;
    await write(records, true);
    parts = await all();
    render();
    notify("База и фотографии восстановлены");
  });
$("#csv").onclick = () => {
  const keys = [
      "id",
      "name",
      "price",
      "status",
      "oem",
      "cross",
      "fitment",
      "donor",
      "location",
      "condition",
      "description",
    ],
    headers = [
      "Артикул",
      "Название",
      "Цена",
      "Статус",
      "OEM",
      "Кросс-номера",
      "Применимость",
      "Донор",
      "Место",
      "Состояние",
      "Описание",
    ];
  const cell = (v) =>
    '"' +
    String(v ?? "")
      .replace(/^[=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  download(
    new Blob(
      [
        "\uFEFF" +
          [headers, ...parts.map((p) => keys.map((k) => p[k]))]
            .map((row) => row.map(cell).join(";"))
            .join("\r\n"),
      ],
      { type: "text/csv;charset=utf-8" },
    ),
    "razberi-catalog.csv",
  );
};
guarded(async () => {
  parts = await all();
  render();
});
