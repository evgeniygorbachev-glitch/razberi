import {
  cloud,
  profile,
  edge,
  useDisk,
  localMode,
  cloudReview,
  photoBlob,
  refreshCatalog,
} from "./cloud.js";
import { readPartsTable } from "./parts-import.js";
import {
  reviewLabels,
  reviewStatus,
  priceReviewMarkup,
} from "./price-review.js";
import { mountAccount } from "./admin.js";
import { openAvito } from "./avito.js";
import QRCode from "qrcode";
import JSZip from "jszip";
import { all, write, remove, restoreCatalog, addParts } from "./db.js";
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
async function preparePhoto(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    const maxSide = 2048;
    const targetBytes = 650 * 1024;
    if (longest <= maxSide && file.size <= targetBytes) return file;
    const format = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    const canvas = document.createElement("canvas");
    try {
      const context = canvas.getContext("2d");
      if (!context) return file;
      let best = longest <= maxSide ? file : null;
      let drawn = false;
      for (const [side, quality] of [
        [maxSide, 0.85],
        [maxSide, 0.75],
        [1600, 0.75],
        [1600, 0.65],
      ]) {
        const size = Math.min(1, side / longest);
        const width = Math.max(1, Math.round(bitmap.width * size));
        const height = Math.max(1, Math.round(bitmap.height * size));
        if (!drawn || canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          context.drawImage(bitmap, 0, 0, width, height);
          drawn = true;
        }
        const optimized = await new Promise((resolve) =>
          canvas.toBlob(resolve, format, quality),
        );
        if (optimized && (!best || optimized.size < best.size)) best = optimized;
        if (best && best.size <= targetBytes) break;
      }
      return best && best.size <= 15 * 1024 * 1024 ? best : file;
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
}

const money = (n) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n || 0);
let donors = [];
let donorFilter = "";
const statuses = ["В наличии", "В резерве", "Продана"];
const partCategories = [
  "Двигатель и навесное",
  "Трансмиссия",
  "Кузов",
  "Оптика",
  "Подвеска",
  "Рулевое управление",
  "Тормозная система",
  "Электрика и электроника",
  "Салон",
  "Охлаждение и климат",
  "Топливная система",
  "Выхлопная система",
  "Колёса и шины",
  "Прочее",
];
let parts = [],
  photoDraft = [],
  active = null,
  urls = [];
const url = (b) => {
  const u = URL.createObjectURL(b);
  urls.push(u);
  return u;
};
const pendingImages = new WeakMap();
const catalogPhotos = new IntersectionObserver((entries, observer) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    pendingImages.get(target)?.();
  }
});

function displayPhoto(image, photo, lazy = false) {
  const load = async () => {
    try {
      const blob = await photoBlob(photo);
      if (image.isConnected && pendingImages.get(image) === load) {
        image.removeAttribute("title");
        image.src = url(blob);
      }
    } catch {
      if (image.isConnected && pendingImages.get(image) === load) {
        image.removeAttribute("src");
        image.title = "Не удалось загрузить фото";
      }
    }
  };
  pendingImages.set(image, load);
  if (lazy && !photo.blob) catalogPhotos.observe(image);
  else void load();
}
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
export function mountWarehouse() {
  $("#app").innerHTML = `
    <a class="skip-link" href="#warehouse-main">К основному содержанию</a>
    <header class="workspace-header">
      <div class="brand"><span class="logo" aria-hidden="true">Р</span>Разбери</div>
      <div class="warehouse-header-actions">
        <span class="local">${cloud ? "Общий склад" : "Локальный склад"}</span>
        ${cloud ? '<button type="button" id="account-trigger" aria-controls="account">Личный кабинет</button>' : ""}
        ${localMode ? '<a class="button" href="./">Общий склад</a>' : ""}
      </div>
    </header>
    <main id="warehouse-main" tabindex="-1">
      <div class="heading warehouse-heading">
        <div><h1>Запчасти на складе</h1><p class="muted">Каталог, остатки и продажи.</p></div>
        <div class="warehouse-actions">
          <button type="button" class="primary" id="add"><span aria-hidden="true">＋</span> Добавить запчасть</button>
          <button type="button" id="donors">Доноры и окупаемость</button>
        </div>
      </div>
      <section class="warehouse-overview" aria-label="Сводка по складу">
        <section class="overview-stock" aria-labelledby="overview-stock-title">
          <h2 id="overview-stock-title">Остатки</h2>
          <div class="stock-metrics" id="stock-metrics"></div>
        </section>
        <section class="overview-sales" aria-labelledby="overview-sales-title">
          <div class="overview-sales-main"><h2 id="overview-sales-title">Продажи и затраты</h2><div id="sales-result"></div></div>
          <div class="sales-metrics" id="sales-metrics"></div>
        </section>
      </section>
      <section class="warehouse-catalog" aria-labelledby="catalog-title">
        <div class="catalog-head">
          <h2 id="catalog-title">Каталог</h2>
          <div class="tools">
            ${cloud ? '<button type="button" id="cloud-refresh">Обновить склад</button>' : ""}
            <button type="button" id="import-csv">Импорт Excel / CSV</button>
          </div>
        </div>
        <div class="catalog-filters">
          <div class="catalog-search-row">
            <label class="catalog-search">Поиск запчастей
              <input type="search" class="search" id="search" placeholder="Название, OEM, кросс или полка">
            </label>
            <button type="button" id="scan-qr">Найти по QR</button>
            ${cloud ? '<button type="button" id="avito">Авито</button>' : ""}
          </div>
          <div class="catalog-filter-row">
            <label>Категория запчасти<select id="part-category-filter"></select></label>
            <label>Статус<select id="status"><option value="">Все статусы</option>${statuses.map((status) => `<option>${status}</option>`).join("")}</select></label>
            <label>Статус цены<select id="price-check"><option value="">Все цены</option>${
              cloud
                ? Object.entries(reviewLabels)
                    .map(
                      ([value, label]) =>
                        `<option value="${value}">${label}</option>`,
                    )
                    .join("")
                : '<option value="no">Цена не проверена</option><option value="yes">Цена проверена</option>'
            }</select></label>
            <label>Сортировка<select id="sort"><option value="new">Сначала новые</option><option value="name">По названию</option><option value="price">По цене</option></select></label>
          </div>
        </div>
        <div class="catalog-results"><p id="count" role="status" class="muted"></p><button type="button" class="quiet" id="all-parts">Все запчасти</button></div>
        <div id="grid" class="grid"></div>
      </section>
      <section class="warehouse-data" aria-labelledby="warehouse-data-title">
        <div><h2 id="warehouse-data-title">Данные и резервные копии</h2>
          <p>${cloud ? "ZIP-копия включает карточки, фото, доноров и продажи." : "Данные хранятся в этом браузере. Сохраняйте ZIP-копию отдельно."}</p>
          <p class="hint backup-date" id="backup-date"></p>
        </div>
        <div class="tools">
          <button type="button" id="backup">Скачать резервную копию</button>
          <button type="button" id="restore">Восстановить из копии</button>
          <button type="button" id="csv">Экспорт таблицы</button>
          ${cloud && profile.role === "admin" && useDisk ? '<button type="button" id="disk-backup">Копия на Яндекс Диск</button>' : ""}
        </div>
      </section>
    </main>
    <dialog id="editor" aria-labelledby="editor-title"></dialog>
    <dialog id="detail" aria-labelledby="part-title"></dialog>
    <input type="file" id="restore-file" accept=".zip" hidden>
    <div id="print-area"></div>
  `;
  document.body.append($("#print-area"));
  $(".skip-link").onclick = (event) => {
    event.preventDefault();
    const visibleTitle = [
      $("#account-title"),
      $("#account-users-title"),
      $("#account-prices-title"),
      $("#account-integrations-title"),
    ].find((title) => title && !title.closest("[hidden]"));
    (visibleTitle || $("#warehouse-main")).focus();
  };
  let refreshReviewList = () => {};
  if (cloud) {
    $("#cloud-refresh").onclick = () => location.reload();
    $("#avito").onclick = () =>
      openAvito({
        parts,
        userId: profile.id,
        isAdmin: profile.role === "admin",
      });
    refreshReviewList = mountAccount({
      warehouse: $("#warehouse-main"),
      trigger: $("#account-trigger"),
      getParts: () => parts,
      openPart: (id) => show(id),
      refreshParts: async () => {
        await refreshCatalog();
        parts = await all();
        donors = await all("donors");
        render();
      },
      logout: async () => {
        const { error } = await cloud.auth.signOut({ scope: "local" });
        if (error) throw error;
        const home = new URL(location.href);
        home.hash = "";
        history.replaceState(history.state, "", home);
        location.reload();
      },
    });
    const prepareFromAccount = $("[data-open-catalog-avito]");
    if (prepareFromAccount)
      prepareFromAccount.onclick = () => $("#avito").click();
    if (profile.role !== "admin") $("#restore").hidden = true;
  }
  function render() {
    urls.forEach(URL.revokeObjectURL);
    urls = [];
    const available = parts.filter((p) => p.status === "В наличии");
    const spent = donors.reduce((sum, d) => sum + d.cost + d.expenses, 0);
    const soldParts = parts.filter((p) => p.sale);
    const revenue = soldParts.reduce((sum, p) => sum + p.sale.price, 0);
    const unknownSales = parts.filter(
      (p) => p.status === "Продана" && !p.sale,
    ).length;
    const metric = (label, value, note) => `
      <div class="stat"><span>${label}</span><strong>${value}</strong>${note ? `<small>${note}</small>` : ""}</div>
    `;
    $("#stock-metrics").innerHTML = [
      metric(
        "В наличии",
        available.length,
        `Всего в каталоге: ${parts.length}`,
      ),
      metric(
        "Стоимость в наличии",
        money(available.reduce((sum, p) => sum + p.price, 0)),
      ),
    ].join("");
    $("#sales-result").innerHTML = metric(
      "Выручка минус затраты",
      money(revenue - spent),
    );
    $("#sales-metrics").innerHTML = [
      metric("Выручка", money(revenue)),
      metric("Вложено в доноров", money(spent)),
      metric(
        "Продано деталей",
        soldParts.length,
        unknownSales ? `Ещё ${unknownSales} без суммы` : "",
      ),
    ].join("");
    const categoryFilter = $("#part-category-filter");
    const selectedCategory = categoryFilter.value;
    const filterOptions =
      '<option value="">Все категории</option><option value=":uncategorized">Без категории</option>' +
      categoryOptions(undefined, "category:");
    if (categoryFilter.dataset.options !== filterOptions) {
      categoryFilter.innerHTML = filterOptions;
      categoryFilter.dataset.options = filterOptions;
      categoryFilter.value = selectedCategory;
    }
    const category = categoryFilter.value;
    const q = $("#search").value.toLocaleLowerCase().trim(),
      st = $("#status").value;
    let list = parts.filter(
      (p) =>
        (!st || p.status === st) &&
        (!category ||
          (category === ":uncategorized"
            ? !p.category
            : "category:" + p.category === category)) &&
        (!donorFilter || p.donorId === donorFilter) &&
        (!$("#price-check").value ||
          (cloud
            ? reviewStatus(p) === $("#price-check").value
            : Boolean(p.priceCheckedAt) ===
              ($("#price-check").value === "yes"))) &&
        (!q ||
          [
            p.name,
            p.id,
            p.oem,
            p.cross,
            p.fitment,
            p.donor,
            p.location,
            p.category,
          ]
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
    $("#count").textContent =
      `Показано ${list.length} из ${parts.length}${donorFilter ? " · Донор: " + (donors.find((d) => d.id === donorFilter)?.name || "") : ""}`;
    catalogPhotos.disconnect();
    $("#grid").innerHTML = list.length
      ? list
          .map(
            (p) =>
              `<button class="card" data-id="${esc(p.id)}" aria-label="Открыть ${esc(p.name)}"><div class="cover${p.photos.length ? "" : " cover-placeholder"}">${p.photos.length ? `<img alt="${esc(p.name)}" loading="lazy">` : '<span class="no-photo"><b aria-hidden="true">▧</b>Нет фотографии</span>'}</div><div class="card-body"><div class="card-top"><span class="muted">${esc(p.id)}</span><span class="badge ${p.status === "Продана" ? "sold" : p.status === "В резерве" ? "reserve" : ""}">${esc(p.status)}</span></div><h3>${esc(p.name)}</h3>${p.category ? `<p>${esc(p.category)}</p>` : ""}<p>${esc(p.donor || "Автомобиль не указан")}</p><p>OEM: ${esc(p.oem || "—")}</p><div class="card-bottom"><span class="price">${money(p.price)}</span><span class="card-location">${p.location ? `Место: ${esc(p.location)}` : "Место не указано"}</span></div>${cloud ? `<p class="review-state ${reviewStatus(p)}">${reviewLabels[reviewStatus(p)]}</p>${p.discountReview?.status === "pending" ? '<p class="review-state pending">Снижение на согласовании</p>' : ""}` : `<p class="price-state">${p.priceCheckedAt ? "✓ Цена проверена" : "Цена не проверена"}</p>`}</div></button>`,
          )
          .join("")
      : `<div class="empty"><h2>${parts.length ? "Ничего не найдено" : "Начните с первой детали"}</h2><p>${parts.length ? "Попробуйте другой номер или сбросьте фильтры." : "Добавьте фотографию, номер и место хранения. Всё нужное для продажи будет в одной карточке."}</p>${!parts.length ? '<button id="first">Добавить запчасть</button>' : '<button type="button" id="reset-empty">Сбросить фильтры</button>'}</div>`;
    $("#reset-empty")?.addEventListener("click", () => {
      $("#all-parts").click();
      $("#search").focus();
    });
    $("#first")?.addEventListener("click", () => edit());
    $("#grid").querySelectorAll(".card").forEach((button, index) => {
      button.onclick = () => show(button.dataset.id);
      const image = button.querySelector(".cover img");
      if (image) displayPhoto(image, list[index].photos[0], true);
    });
    $("#backup-date").textContent = localStorage.getItem("razberi-backup")
      ? "Последняя копия: " + localStorage.getItem("razberi-backup")
      : "";
    refreshReviewList();
  }
  function categoryOptions(selected, prefix = "") {
    return [
      ...new Set([
        ...partCategories,
        ...parts.map((part) => part.category).filter(Boolean),
      ]),
    ]
      .sort((a, b) => a.localeCompare(b, "ru"))
      .map(
        (name) =>
          `<option value="${esc(prefix + name)}" ${name === selected ? "selected" : ""}>${esc(name)}</option>`,
      )
      .join("");
  }

  const field = (label, name, value = "", type = "text", readOnly = false) =>
    `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${readOnly ? "readonly" : ""} ${name === "name" ? 'required maxlength="180"' : ""} ${type === "number" ? 'min="0" max="999999999" step="0.01"' : ""}></label>`;
  function edit(p) {
    active = p || null;
    photoDraft = p ? [...p.photos] : [];
    $("#detail").close();
    $("#editor").innerHTML =
      `<form id="part-form"><div class="dialog-head"><h2 id="editor-title">${p ? "Редактировать деталь" : "Новая запчасть"}</h2><button type="button" data-close aria-label="Закрыть">✕</button></div><div class="dialog-body"><div class="form-grid">${field("Название *", "name", p?.name)}<label>Категория запчасти<select name="category"><option value="">Без категории</option>${categoryOptions(p?.category)}</select></label>${field("Цена, ₽", "price", p?.price || (cloud ? "" : 0), "number", cloud && !!p && reviewStatus(p) === "approved")}${cloud && p && reviewStatus(p) === "approved" ? '<p class="hint wide">Согласованную цену можно снизить через заявку в карточке детали.</p>' : ""}<label>Донор из учёта<select name="donorId"><option value="">Без привязки</option>${donors.map((d) => `<option value="${esc(d.id)}" ${p?.donorId === d.id ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>${field("Описание автомобиля (если нет донора)", "donor", p?.donor)}${field("OEM-номер", "oem", p?.oem)}${field("Место хранения", "location", p?.location)}<label>Статус<select name="status">${statuses.map((s) => `<option ${p?.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label><label class="wide">Применимость<textarea name="fitment" placeholder="Модель, кузов, годы, двигатель и ограничения">${esc(p?.fitment)}</textarea></label><label class="wide">Кросс-номера<textarea name="cross" placeholder="По одному номеру на строку">${esc(p?.cross)}</textarea></label>${field("Источник применимости / кроссов", "source", p?.source)}${field("Состояние и дефекты", "condition", p?.condition)}<div class="wide"><h3 class="section-title">Фотографии</h3><p class="hint">JPEG, PNG или WebP, до 15 МБ на фото. Большие снимки сжимаются автоматически. Первая фотография — главная.</p><input id="photos-input" type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="Добавить фотографии"><div class="photos" id="photos-preview"></div></div><label class="wide">Описание для покупателя<textarea name="description" rows="6">${esc(p?.description)}</textarea></label><div class="wide"><button type="button" id="generate">Составить из полей карточки</button><p class="hint">Только введённые сведения. Текст можно отредактировать перед публикацией.</p></div><label class="wide">Внутренняя заметка<textarea name="note">${esc(p?.note)}</textarea></label></div></div><div class="dialog-actions"><p data-save-status role="status"></p><p data-save-error class="form-error" role="alert"></p><button type="button" data-close>Отмена</button>${p ? '<button class="primary" type="submit">Сохранить деталь</button><button type="submit" id="save-print">Сохранить и печатать этикетку</button>' : '<button class="primary" type="submit" id="save-print">Сохранить и печатать этикетку</button><button type="submit">Сохранить деталь</button>'}</div></form>`;
    $("#editor")
      .querySelectorAll("[data-close]")
      .forEach((b) => (b.onclick = () => $("#editor").close()));
    $("#photos-input").onchange = async (event) => {
      const input = event.target;
      const buttons = form.querySelectorAll("[type=submit]");
      const photos = [];
      input.disabled = true;
      buttons.forEach((button) => (button.disabled = true));
      saveError.textContent = "";
      try {
        for (const [index, file] of [...input.files].entries()) {
          saveStatus.textContent = `Подготавливаем фото ${index + 1} из ${input.files.length}…`;
          if (
            !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
            file.size > 15 * 1024 * 1024
          )
            throw Error("Нужны JPEG, PNG или WebP размером до 15 МБ.");
          const blob = await preparePhoto(file);
          const extension = blob.type === "image/webp" ? ".webp" : ".png";
          const name = blob.type === file.type
            ? file.name
            : file.name.replace(/\.[^.]+$/, "") + extension;
          photos.push({ name, blob });
        }
        if (form.isConnected && editor.open) {
          photoDraft.push(...photos);
          preview();
        }
      } catch {
        saveError.textContent =
          "Не удалось открыть фотографии. Проверьте формат JPEG, PNG или WebP и размер до 15 МБ.";
      } finally {
        input.disabled = false;
        buttons.forEach((button) => (button.disabled = false));
        saveStatus.textContent = "";
        input.value = "";
      }
    };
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
    const form = $("#part-form");
    const editor = $("#editor");
    const saveStatus = form.querySelector("[data-save-status]");
    const saveError = form.querySelector("[data-save-error]");
    const id = p?.id || "P-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const createdAt = p?.createdAt || Date.now();
    let saving = false;
    editor.oncancel = (event) => {
      if (saving) event.preventDefault();
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (saving || $("#photos-input").disabled) return;
      const fields = Object.fromEntries(new FormData(form));
      const print = event.submitter?.id === "save-print";
      const controls = form.querySelectorAll(
        "[type=submit], [data-close], #photos-input",
      );
      saveError.textContent = "";
      saving = true;
      controls.forEach((control) => (control.disabled = true));
      try {
        fields.name = fields.name.trim();
        if (!fields.name) throw Error("Укажите название.");
        fields.price = Number(fields.price);
        if (!Number.isFinite(fields.price) || fields.price < 0)
          throw Error("Укажите корректную цену.");
        if (fields.status === "Продана" && !p?.sale && p?.status !== "Продана")
          throw Error("Для смены статуса нажмите «Продать деталь» в карточке.");
        if (p?.sale && fields.status !== "Продана")
          throw Error("Сначала отмените продажу в карточке.");
        const donor = donors.find((item) => item.id === fields.donorId);
        if (donor) fields.donor = donor.name;
        saveStatus.textContent =
          cloud && photoDraft.length
            ? `Загружаем фото (0 из ${photoDraft.length})…`
            : "Сохраняем карточку…";
        await write(
          [
            {
              ...fields,
              sale: p?.sale || null,
              id,
              createdAt,
              updatedAt: Date.now(),
              photos: [...photoDraft],
              priceCheckedAt:
                p?.price === fields.price ? p.priceCheckedAt || null : null,
            },
          ],
          false,
          "parts",
          (completed, total) => {
            saveStatus.textContent =
              completed === total
                ? "Сохраняем карточку…"
                : `Загружаем фото (${completed} из ${total})…`;
          },
        );
        parts = await all();
        editor.close();
        render();
        notify("Деталь сохранена");
        if (print) openLabel(parts.find((part) => part.id === id));
      } catch (error) {
        saveError.textContent =
          error.message || "Не удалось сохранить карточку.";
      } finally {
        saveStatus.textContent = "";
        saving = false;
        controls.forEach((control) => (control.disabled = false));
      }
    };
    preview();
    $("#editor").showModal();
    $("#part-form [name=name]").focus();
  }
  function preview() {
    $("#photos-preview").innerHTML = photoDraft
      .map(
        (p, i) =>
          `<div class="thumb"><img alt="Фото ${i + 1}"><button type="button" data-main="${i}">${i === 0 ? "Главное" : "Сделать главным"}</button><button type="button" data-remove="${i}">Удалить</button></div>`,
      )
      .join("");
    $("#photos-preview")
      .querySelectorAll("img")
      .forEach((image, index) => displayPhoto(image, photoDraft[index]));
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
      [
        "Продажа",
        p.sale ? `${money(p.sale.price)} · ${p.sale.channel}` : "Не записана",
      ],
      ...(!cloud
        ? [
            [
              "Проверка цены",
              p.priceCheckedAt
                ? new Date(p.priceCheckedAt).toLocaleString("ru-RU")
                : "Не проверена",
            ],
          ]
        : []),
      ["Категория", p.category],
      ["OEM", p.oem],
      ["Донор", p.donor],
      ["Место", p.location],
      ["Состояние", p.condition],
      ["Применимость", p.fitment],
      ["Кросс-номера", p.cross],
      ["Источник", p.source],
    ];
    $("#detail").innerHTML =
      `<div class="dialog-head"><div><span class="hint">${esc(p.id)}</span><h2 id="part-title">${esc(p.name)}</h2></div><button id="close-detail" aria-label="Закрыть">✕</button></div><div class="dialog-body"><div class="detail-layout"><div>${p.photos.length ? `<img class="hero-photo" id="hero-photo" alt="${esc(p.name)}"><div class="photos">${p.photos.map((_, i) => `<button class="thumb" data-photo="${i}" aria-label="Посмотреть фото ${i + 1}"><img alt="Фото ${i + 1}"></button>`).join("")}</div>` : '<div class="cover no-photo">Фотографии пока не добавлены</div>'}<div class="tools"><button id="label">Печать QR-этикетки</button><button id="print-card">Печать карточки A4</button></div><p class="hint">QR содержит складской номер. Чтобы открыть карточку, нажмите «Найти по QR» в каталоге.</p></div><div><strong class="price">${cloud && !p.price ? "Цена не указана" : money(p.price)}</strong>${cloud ? priceReviewMarkup(p, esc, money, profile.role === "admin") : `<p><button id="check-price" aria-pressed="${Boolean(p.priceCheckedAt)}">${p.priceCheckedAt ? "✓ Цена проверена — снять отметку" : "Отметить цену проверенной"}</button></p>`}<dl>${entries.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v || "—")}</dd>`).join("")}</dl></div></div><h3>Описание для покупателя</h3><div class="description">${esc(p.description || "Описание пока не заполнено.")}</div><button id="copy" style="margin-top:16px">Скопировать описание</button>${p.note ? `<h3>Внутренняя заметка</h3><div class="description">${esc(p.note)}</div>` : ""}</div><div class="dialog-actions"><button class="danger" id="delete">Удалить деталь</button><button id="edit">Редактировать</button>${p.sale ? '<button id="undo-sale">Отменить продажу</button>' : `<button class="primary" id="sell" ${cloud && reviewStatus(p) !== "approved" ? "disabled" : ""}>Продать деталь</button>`}</div>`;
    if (!cloud)
      $("#check-price").onclick = () =>
        guarded(async () => {
          $("#check-price").disabled = true;
          try {
            await write([
              {
                ...p,
                priceCheckedAt: p.priceCheckedAt ? null : Date.now(),
                updatedAt: Date.now(),
              },
            ]);
            parts = await all();
            $("#detail").close();
            render();
            show(p.id);
          } finally {
            $("#check-price").disabled = false;
          }
        });
    if (cloud) {
      const decide = async (action, fields) => {
        await cloudReview(p.id, action, fields);
        parts = await all();
        $("#detail").close();
        render();
        show(p.id);
      };
      const runReview = (button, action, fields) => {
        button.disabled = true;
        void guarded(async () => {
          try {
            await decide(action, fields);
          } finally {
            button.disabled = false;
          }
        });
      };
      $("#detail")
        .querySelectorAll("[data-review-action]")
        .forEach((button) => {
          button.onclick = () => runReview(button, button.dataset.reviewAction);
        });
      $("#detail")
        .querySelectorAll("form[data-review-form]")
        .forEach((form) => {
          form.onsubmit = (event) => {
            event.preventDefault();
            const fields = new FormData(form);
            runReview(event.submitter, form.dataset.reviewForm, {
              reason: fields.get("reason"),
              proposed: fields.get("proposed")
                ? Number(fields.get("proposed"))
                : null,
            });
          };
        });
    }
    $("#close-detail").onclick = () => $("#detail").close();
    $("#edit").onclick = () => edit(p);
    $("#sell")?.addEventListener("click", () => sell(p));
    $("#undo-sale")?.addEventListener("click", () =>
      guarded(async () => {
        if (
          !confirm(
            "Отменить продажу и вернуть деталь в наличие? Выручка донора будет пересчитана.",
          )
        )
          return;
        await write([
          { ...p, sale: null, status: "В наличии", updatedAt: Date.now() },
        ]);
        parts = await all();
        $("#detail").close();
        render();
        show(p.id);
      }),
    );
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
    const hero = $("#hero-photo");
    if (hero) displayPhoto(hero, p.photos[0]);
    $("#detail").querySelectorAll("[data-photo]").forEach((button, index) => {
      const photo = p.photos[index];
      displayPhoto(button.querySelector("img"), photo);
      button.onclick = () => displayPhoto(hero, photo);
    });
    $("#label").onclick = () => openLabel(p);
    $("#print-card").onclick = () => guarded(() => printPartCard(p));
    $("#detail").showModal();
  }
  $("#add").onclick = () => edit();
  ["search", "status", "price-check", "sort", "part-category-filter"].forEach(
    (id) =>
      $("#" + id).addEventListener(
        id === "search" ? "input" : "change",
        render,
      ),
  );
  async function backupTo(destination, button) {
    button.disabled = true;
    try {
      const zip = new JSZip(),
        records = [];
      for (const p of parts) {
        const photos = [];
        for (let i = 0; i < p.photos.length; i++) {
          const ph = p.photos[i],
            path = `photos/${p.id}/${i}`;
          const blob = await photoBlob(ph);
          zip.file(path, await blob.arrayBuffer());
          photos.push({ path, name: ph.name, type: blob.type || ph.type });
        }
        records.push({ ...p, photos });
      }
      zip.file(
        "catalog.json",
        JSON.stringify(
          { format: "razberi", version: 2, parts: records, donors },
          null,
          2,
        ),
      );
      const archive = await zip.generateAsync({
        type: "blob",
        mimeType: "application/zip",
      });
      if (destination === "disk")
        await edge("backup", {
          id: crypto.randomUUID(),
          body: archive,
          type: archive.type,
        });
      else
        download(
          archive,
          `razberi-${new Date().toISOString().slice(0, 10)}.zip`,
        );
      localStorage.setItem(
        "razberi-backup",
        new Date().toLocaleString("ru-RU"),
      );
      render();
      notify(
        destination === "disk"
          ? "Копия сохранена на Яндекс Диске."
          : "Копия подготовлена. Сохраните скачанный ZIP на Диск.",
      );
    } finally {
      button.disabled = false;
    }
  }
  $("#backup").onclick = (event) =>
    guarded(() => backupTo("download", event.currentTarget));
  $("#disk-backup")?.addEventListener("click", (event) =>
    guarded(() => backupTo("disk", event.currentTarget)),
  );
  $("#restore").onclick = () => $("#restore-file").click();
  $("#restore-file").onchange = (e) =>
    guarded(async () => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      const zip = await JSZip.loadAsync(file).catch(() => {
        throw Error(
          "Не удалось открыть ZIP. Выберите резервную копию, скачанную из «Разбери».",
        );
      });
      if (!zip.file("catalog.json")) throw Error("В архиве нет catalog.json");
      const data = JSON.parse(await zip.file("catalog.json").async("string"));
      if (
        data.format !== "razberi" ||
        ![1, 2].includes(data.version) ||
        !Array.isArray(data.parts)
      )
        throw Error("Неподдерживаемый формат копии");
      const donorRecords = data.version === 2 ? data.donors : [];
      if (!Array.isArray(donorRecords))
        throw Error("Повреждённый список доноров");
      const donorIds = new Set();
      for (const d of donorRecords) {
        if (
          typeof d.id !== "string" ||
          !/^D-[A-Z0-9-]+$/.test(d.id) ||
          donorIds.has(d.id) ||
          typeof d.name !== "string" ||
          !d.name.trim() ||
          !Number.isFinite(d.cost) ||
          d.cost < 0 ||
          !Number.isFinite(d.expenses) ||
          d.expenses < 0
        )
          throw Error("Повреждённые данные донора");
        donorIds.add(d.id);
      }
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
        if (p.donorId && !donorIds.has(p.donorId))
          throw Error("Не найден донор детали");
        if (
          p.sale &&
          (p.status !== "Продана" ||
            !Number.isFinite(p.sale.price) ||
            p.sale.price < 0 ||
            typeof p.sale.channel !== "string" ||
            !p.sale.channel.trim() ||
            !Number.isFinite(p.sale.at))
        )
          throw Error("Повреждённые данные продажи");
        ids.add(p.id);
        const clean = {
          id: p.id,
          name: p.name,
          price: p.price,
          donorId: p.donorId || "",
          sale: p.sale
            ? { price: p.sale.price, channel: p.sale.channel, at: p.sale.at }
            : null,
          priceCheckedAt:
            Number.isFinite(p.priceCheckedAt) && p.priceCheckedAt > 0
              ? p.priceCheckedAt
              : null,
          status: p.status,
          createdAt: p.createdAt,
          updatedAt: Date.now(),
          photos: [],
        };
        for (const key of [
          "category",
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
      await restoreCatalog(records, donorRecords);
      donors = await all("donors");
      parts = await all();
      render();
      notify("База и фотографии восстановлены");
    });
  $("#csv").onclick = () => {
    const keys = [
        "id",
        "name",
        "price",
        "priceCheckedAt",
        "salePrice",
        "saleChannel",
        "status",
        "category",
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
        "Дата проверки цены",
        "Фактическая цена продажи",
        "Канал продажи",
        "Статус",
        "Категория",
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
            [
              headers,
              ...parts.map((p) =>
                keys.map((k) =>
                  k === "priceCheckedAt"
                    ? p[k]
                      ? new Date(p[k]).toLocaleString("ru-RU")
                      : "Не проверена"
                    : k === "salePrice"
                      ? p.sale?.price
                      : k === "saleChannel"
                        ? p.sale?.channel
                        : p[k],
                ),
              ),
            ]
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
    donors = await all("donors");
    render();
    const partId = new URLSearchParams(location.search).get("part");
    if (cloud && partId && !location.hash.startsWith("#account")) {
      if (parts.some((part) => part.id === partId)) show(partId);
      else notify("Эта деталь не найдена на складе.");
    }
  });

  const labelDialog = document.createElement("dialog");
  labelDialog.id = "label-dialog";
  document.body.append(labelDialog);
  function openLabel(p) {
    if (!p) return;
    $("#detail").close();
    labelDialog.innerHTML = `<div class="dialog-head"><h2>Печать этикеток</h2><button id="close-label" aria-label="Закрыть">✕</button></div><div class="dialog-body"><div class="form-grid"><label>Формат<select id="label-size"><option value="58">Термоэтикетка 58 × 40 мм</option><option value="100">Термоэтикетка 100 × 60 мм</option><option value="a4">Лист A4, этикетки 90 × 50 мм</option></select></label><label>Количество копий<input id="label-copies" type="number" min="1" max="100" value="1"></label></div><p class="hint">В окне печати выберите тот же размер бумаги, масштаб 100% и отключите колонтитулы. QR содержит складской номер детали.</p><div id="label-preview"></div></div><div class="dialog-actions"><button class="primary" id="print-label">Печатать</button></div>`;
    const preferredSize = localStorage.getItem("razberi-label-size");
    if (["58", "100", "a4"].includes(preferredSize))
      $("#label-size").value = preferredSize;
    $("#close-label").onclick = () => labelDialog.close();
    const make = async () => {
      const qr = await QRCode.toDataURL(p.id, {
        width: 300,
        margin: 2,
        errorCorrectionLevel: "M",
      });
      return `<section class="stock-label"><img src="${qr}" alt="QR-код ${esc(p.id)}"><div><h2>${esc(p.name)}</h2><b>${esc(p.id)}</b><p>OEM: ${esc(p.oem || "—")}</p><p>Полка: ${esc(p.location || "—")}</p></div></section>`;
    };
    guarded(async () => {
      $("#label-preview").innerHTML = await make();
    });
    $("#print-label").onclick = () =>
      guarded(async () => {
        const count = Number($("#label-copies").value),
          size = $("#label-size").value;
        if (!Number.isInteger(count) || count < 1 || count > 100)
          throw Error("Укажите от 1 до 100 копий");
        const html = await make(),
          area = $("#print-area");
        area.innerHTML = html.repeat(count);
        area.className = size === "a4" ? "sheet" : "thermal";
        let style = $("#label-print-style");
        if (!style) {
          style = document.createElement("style");
          style.id = "label-print-style";
          document.head.append(style);
        }
        const w = size === "58" ? 58 : size === "100" ? 100 : 90,
          h = size === "58" ? 40 : size === "100" ? 60 : 50;
        style.textContent = `@media print { @page { size: ${size === "a4" ? "A4" : w + "mm " + h + "mm"}; margin: ${size === "a4" ? "10mm" : "0"}; } #print-area {padding:0!important} #print-area.sheet {display:grid!important;grid-template-columns:90mm 90mm;gap:0 5mm} #print-area .stock-label {width:${w}mm;height:${h}mm;padding:3mm;break-inside:avoid;overflow:hidden} #print-area.thermal .stock-label {break-after:page} #print-area.thermal .stock-label:last-child {break-after:auto} #print-area .stock-label img {width:${size === "58" ? 20 : 28}mm;height:${size === "58" ? 20 : 28}mm} #print-area .stock-label h2 {font-size:${size === "58" ? 9 : 12}pt} #print-area .stock-label {font-size:${size === "58" ? 7 : 9}pt} }`;
        await Promise.all(
          [...area.querySelectorAll("img")].map((i) => i.decode()),
        );
        localStorage.setItem("razberi-label-size", size);
        labelDialog.close();
        window.print();
      });
    labelDialog.showModal();
  }
  $("#all-parts").onclick = () => {
    donorFilter = "";
    $("#search").value = "";
    $("#status").value = "";
    $("#price-check").value = "";
    $("#part-category-filter").value = "";
    render();
  };
  const businessDialog = document.createElement("dialog");
  businessDialog.id = "business-dialog";
  document.body.append(businessDialog);
  function sell(p) {
    if (cloud && reviewStatus(p) !== "approved") return;
    $("#detail").close();
    businessDialog.innerHTML = `<form id="sale-form"><div class="dialog-head"><h2>Продажа детали</h2><button type="button" id="close-business" aria-label="Закрыть">✕</button></div><div class="dialog-body"><p>${esc(p.name)} · ${esc(p.id)}</p><div class="form-grid">${field("Фактическая цена продажи, ₽", "salePrice", p.price, "number")}<label>Канал продажи<select name="channel"><option>Авито</option><option>Дром</option><option>На складе</option><option>Телефон</option><option>Сайт</option><option>Другой</option></select></label></div><p class="hint">Эта сумма войдёт в выручку донора. Деталь получит статус «Продана». ${cloud ? "Для продажи дешевле согласованной цены сначала согласуйте снижение." : ""}</p></div><div class="dialog-actions"><button class="primary" type="submit">Подтвердить продажу</button></div></form>`;
    $("#close-business").onclick = () => businessDialog.close();
    $("#sale-form").onsubmit = (e) => {
      e.preventDefault();
      guarded(async () => {
        const form = new FormData(e.target),
          price = Number(form.get("salePrice")),
          channel = form.get("channel");
        if (!form.get("salePrice") || !Number.isFinite(price) || price < 0)
          throw Error("Укажите неотрицательную цену продажи");
        if (cloud && price < p.price)
          throw Error(
            "Для продажи дешевле согласованной цены сначала согласуйте снижение.",
          );
        e.submitter.disabled = true;
        try {
          await write([
            {
              ...p,
              status: "Продана",
              sale: { price, channel, at: Date.now() },
              updatedAt: Date.now(),
            },
          ]);
          parts = await all();
          businessDialog.close();
          render();
          show(p.id);
          notify("Продажа записана");
        } finally {
          e.submitter.disabled = false;
        }
      });
    };
    businessDialog.showModal();
  }
  $("#donors").onclick = showDonors;
  function showDonors() {
    businessDialog.innerHTML = `<div class="dialog-head"><h2>Доноры и окупаемость</h2><button id="close-business" aria-label="Закрыть">✕</button></div><div class="dialog-body"><p class="hint">Создайте отдельного донора для каждой машины, затем выберите его при редактировании запчастей. В название добавьте внутренний номер, чтобы различать одинаковые машины.</p><form id="donor-form"><div class="form-grid">${field("Название донора *", "name")}${field("Стоимость покупки, ₽", "cost", 0, "number")}${field("Дополнительные затраты, ₽", "expenses", 0, "number")}</div><p><button class="primary" type="submit">Добавить донора</button></p></form><div id="donor-reports">${
      donors
        .map((d) => {
          const linked = parts.filter((p) => p.donorId === d.id),
            sold = linked.filter((p) => p.sale),
            unknown = linked.filter(
              (p) => p.status === "Продана" && !p.sale,
            ).length,
            revenue = sold.reduce((sum, p) => sum + p.sale.price, 0),
            cost = d.cost + d.expenses,
            result = revenue - cost,
            remaining = linked
              .filter((p) => p.status !== "Продана")
              .reduce((sum, p) => sum + p.price, 0);
          return `<section class="donor-report"><h3>${esc(d.name)}</h3><dl><dt>Покупка</dt><dd>${money(d.cost)}</dd><dt>Дополнительные затраты</dt><dd>${money(d.expenses)}</dd><dt>Всего вложено</dt><dd>${money(cost)}</dd><dt>Продано деталей</dt><dd>${sold.length} из ${linked.length}${unknown ? " (ещё " + unknown + " без суммы продажи)" : ""}</dd><dt>Выручка</dt><dd>${money(revenue)}</dd><dt>Выручка минус затраты</dt><dd>${money(result)}</dd><dt>До окупаемости</dt><dd>${money(Math.max(0, cost - revenue))}</dd><dt>Доходность к затратам</dt><dd>${cost ? ((result / cost) * 100).toFixed(1) + "%" : "Не рассчитана: затраты равны нулю"}</dd><dt>Остаток по ценам карточек</dt><dd>${money(remaining)}</dd></dl><p class="hint">Доходность = (выручка − все введённые затраты) / затраты × 100%. Это результат на текущий момент, без оценки непроданных деталей. Комиссии и прочие расходы включите в дополнительные затраты.</p><button data-donor-edit="${esc(d.id)}">Изменить затраты</button><button data-donor-parts="${esc(d.id)}">Запчасти донора</button></section>`;
        })
        .join("") || '<p class="muted">Доноры пока не добавлены.</p>'
    }</div></div>`;
    $("#close-business").onclick = () => businessDialog.close();
    $("#donor-form").onsubmit = (e) => {
      e.preventDefault();
      guarded(async () => {
        const f = new FormData(e.target),
          name = String(f.get("name")).trim(),
          cost = Number(f.get("cost")),
          expenses = Number(f.get("expenses"));
        if (
          !name ||
          ![cost, expenses].every((n) => Number.isFinite(n) && n >= 0)
        )
          throw Error("Заполните название и неотрицательные затраты");
        if (
          donors.some(
            (d) => d.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
          )
        )
          throw Error(
            "Донор с таким названием уже существует. Укажите уникальный номер машины.",
          );
        e.submitter.disabled = true;
        try {
          await write(
            [
              {
                id: "D-" + crypto.randomUUID().toUpperCase(),
                name,
                cost,
                expenses,
              },
            ],
            false,
            "donors",
          );
          donors = await all("donors");
          render();
          showDonors();
        } finally {
          e.submitter.disabled = false;
        }
      });
    };
    businessDialog.querySelectorAll("[data-donor-parts]").forEach(
      (b) =>
        (b.onclick = () => {
          donorFilter = b.dataset.donorParts;
          $("#search").value = "";
          $("#status").value = "";
          $("#price-check").value = "";
          $("#part-category-filter").value = "";
          businessDialog.close();
          render();
        }),
    );
    businessDialog
      .querySelectorAll("[data-donor-edit]")
      .forEach(
        (b) =>
          (b.onclick = () =>
            editDonor(donors.find((d) => d.id === b.dataset.donorEdit))),
      );
    if (!businessDialog.open) businessDialog.showModal();
  }
  function editDonor(d) {
    businessDialog.innerHTML = `<form id="cost-form"><div class="dialog-head"><h2>${esc(d.name)}</h2></div><div class="dialog-body"><div class="form-grid">${field("Стоимость покупки, ₽", "cost", d.cost, "number")}${field("Дополнительные затраты, ₽", "expenses", d.expenses, "number")}</div></div><div class="dialog-actions"><button type="button" id="back-donors">Назад</button><button class="primary" type="submit">Сохранить затраты</button></div></form>`;
    $("#back-donors").onclick = showDonors;
    $("#cost-form").onsubmit = (e) => {
      e.preventDefault();
      guarded(async () => {
        const f = new FormData(e.target),
          cost = Number(f.get("cost")),
          expenses = Number(f.get("expenses"));
        if (![cost, expenses].every((n) => Number.isFinite(n) && n >= 0))
          throw Error("Некорректные затраты");
        e.submitter.disabled = true;
        try {
          await write([{ ...d, cost, expenses }], false, "donors");
          donors = await all("donors");
          render();
          showDonors();
        } finally {
          e.submitter.disabled = false;
        }
      });
    };
  }

  $("#scan-qr").onclick = () =>
    guarded(async () => {
      const { openScanner } = await import("./qr-scanner.js");
      openScanner((code) => {
        const part = parts.find((item) => item.id.toUpperCase() === code);
        return part ? () => show(part.id) : null;
      });
    });

  $("#import-csv").onclick = () => {
    const dialog = document.createElement("dialog");
    dialog.id = "csv-import";
    dialog.innerHTML = `<div class="dialog-head"><h2>Импорт запчастей</h2>
    <button id="close-import" aria-label="Закрыть">✕</button></div>
    <div class="dialog-body">
      <p>Загрузите первый лист Excel (.xlsx) или CSV UTF-8. В первой строке нужна колонка «Название».</p>
      <p class="hint">Совпадающие артикулы пропускаются. Строкам без артикула присваиваются новые номера. Для переноса фотографий и истории продаж используйте ZIP.</p>
      <button id="csv-template">Скачать шаблон CSV</button>
      <label class="scanner-file">Файл Excel или CSV<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
      <p role="status"></p>
      <ul id="csv-preview"></ul>
    </div>
    <div class="dialog-actions"><button id="confirm-import" class="primary" disabled>Добавить детали</button></div>`;
    document.body.append(dialog);
    const input = dialog.querySelector("input");
    const status = dialog.querySelector("[role=status]");
    const preview = dialog.querySelector("#csv-preview");
    const submit = dialog.querySelector("#confirm-import");
    let parsed = null;
    let selection = 0;
    dialog.querySelector("#close-import").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.querySelector("#csv-template").onclick = () => {
      const headers =
        "Артикул;Название;Цена;Статус;Категория;OEM;Кросс-номера;Применимость;Донор;Место;Состояние;Описание";
      const file = new Blob(["\uFEFF" + headers + "\r\n"], {
        type: "text/csv;charset=utf-8",
      });
      download(file, "razberi-import-template.csv");
    };
    input.onchange = async () => {
      const current = ++selection;
      parsed = null;
      submit.disabled = true;
      preview.replaceChildren();
      status.textContent = "";
      const file = input.files[0];
      if (!file) return;
      status.textContent = "Проверяю таблицу…";
      try {
        const result = await readPartsTable(file, parts);
        if (!dialog.open || current !== selection) return;
        parsed = result;
        status.textContent = `К добавлению: ${parsed.parts.length}. Совпадающих артикулов: ${parsed.skipped}.`;
        for (const part of parsed.parts.slice(0, 5)) {
          const item = document.createElement("li");
          item.textContent = `${part.name} · ${money(part.price)}`;
          preview.append(item);
        }
        submit.disabled = !parsed.parts.length;
      } catch (error) {
        if (dialog.open && current === selection)
          status.textContent = error.message;
      }
    };
    submit.onclick = async () => {
      if (!parsed?.parts.length) return;
      const batch = parsed.parts;
      submit.disabled = true;
      input.disabled = true;
      try {
        await addParts(batch);
        parts = await all();
        $("#all-parts").click();
        dialog.close();
        notify(`Добавлено деталей: ${batch.length}`);
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = false;
      } finally {
        input.disabled = false;
      }
    };
    dialog.showModal();
  };

  async function printPartCard(part) {
    const button = $("#print-card");
    button.disabled = true;
    try {
      const photo = part.photos[0]
        ? URL.createObjectURL(await photoBlob(part.photos[0]))
        : "";
      try {
        const qr = await QRCode.toDataURL(part.id, { width: 240, margin: 4 });
        const fields = [
          ["Складской номер", part.id],
          ["Статус", part.status],
          ["Цена", money(part.price)],
          ["OEM", part.oem],
          ["Полка", part.location],
          ["Донор", part.donor],
          ["Состояние", part.condition],
        ];
        const sections = [
          ["Применимость", part.fitment],
          ["Кросс-номера", part.cross],
          ["Описание", part.description],
        ];
        const area = $("#print-area");
        area.className = "part-paper";
        area.innerHTML = `<article>
        <div class="part-paper-head"><div><p>Карточка запчасти</p><h2>${esc(part.name)}</h2></div>
        <img class="part-paper-qr" src="${esc(qr)}" alt="QR-код ${esc(part.id)}"></div>
        ${photo ? `<img class="part-paper-photo" src="${photo}" alt="Фото детали">` : ""}
        <dl>${fields
          .filter(([, value]) => value)
          .map(
            ([label, value]) =>
              `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`,
          )
          .join("")}</dl>
        ${sections
          .filter(([, value]) => value)
          .map(
            ([label, value]) =>
              `<section><h3>${label}</h3><p>${esc(value)}</p></section>`,
          )
          .join("")}
      </article>`;
        let style = $("#label-print-style");
        if (!style) {
          style = document.createElement("style");
          style.id = "label-print-style";
          document.head.append(style);
        }
        style.textContent =
          "@media print { @page { size: A4; margin: 14mm; } }";
        await Promise.all(
          [...area.querySelectorAll("img")].map((image) => image.decode()),
        );
        $("#detail").close();
        if (photo)
          window.addEventListener(
            "afterprint",
            () => URL.revokeObjectURL(photo),
            { once: true },
          );
        window.print();
      } catch (error) {
        if (photo) URL.revokeObjectURL(photo);
        throw error;
      }
    } finally {
      button.disabled = false;
    }
  }
}
