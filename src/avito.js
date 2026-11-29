import { edge } from "./cloud.js";
import { reviewStatus } from "./price-review.js";

const connectionMessages = {
  not_configured: "Добавьте новые ключи Авито в секреты Supabase.",
  bad_credentials: "Авито отклонил пару ключей. Проверьте ключи в Supabase.",
  access_denied:
    "Авторизация прошла. У кабинета нет доступа к настройкам автозагрузки.",
  profile_missing:
    "Авторизация прошла. В кабинете Авито ещё нет профиля автозагрузки.",
  disabled: "Авторизация прошла. Автозагрузка в кабинете выключена.",
  enabled: "Авторизация прошла. Автозагрузка в кабинете включена.",
};

function requiredDetails(part) {
  const missing = [];
  if (part.status !== "В наличии") missing.push("деталь должна быть в наличии");
  if (part.price <= 0 || reviewStatus(part) !== "approved")
    missing.push("согласовать цену");
  if (!part.photos.length) missing.push("добавить фото");
  if (!part.description?.trim()) missing.push("заполнить описание");
  return missing;
}

export function openAvito({ parts, userId, isAdmin }) {
  const dialog = document.createElement("dialog");
  dialog.className = "avito-dialog";
  dialog.setAttribute("aria-labelledby", "avito-title");
  dialog.innerHTML = `<div class="dialog-head"><h2 id="avito-title">Авито</h2>
    <button type="button" data-close aria-label="Закрыть">✕</button></div>
    <div class="dialog-body">
      <p class="hint">Выберите одну деталь, чтобы подготовить текст объявления для ручной публикации на Авито.</p>
      ${
        isAdmin
          ? `<div class="tools"><button type="button" id="avito-connect">Проверить подключение</button><a href="https://www.avito.ru/autoload/settings" target="_blank" rel="noopener noreferrer">Настройки Авито</a></div><p role="status" id="avito-connection"></p>
      <details id="avito-categories" open><summary>Категории объявлений Авито</summary>
        <button type="button" data-category-sync>Обновить разделы с Авито</button>
        <p role="status">Загрузите актуальные разделы из Авито.</p>
        <label hidden>Раздел объявления<select></select></label>
        <ul hidden></ul>
      </details>`
          : '<p class="hint">Категории объявлений Авито может загрузить администратор.</p>'
      }
      <label>Найти деталь <input type="search" autocomplete="off" placeholder="Название, категория, OEM или номер"></label>
      <label class="avito-filter"><input type="checkbox" id="avito-selected-only"> Только отмеченные</label>
      <p class="hint" id="avito-count" role="status"></p>
      <ul class="avito-parts"></ul>
      <p role="status" id="avito-report"></p>
      <p class="hint">Статусы из Авито ищутся по складскому номеру, если он указан в файле автозагрузки как ID объявления.</p>
    </div>
    <div class="dialog-actions"><button type="button" data-close>Закрыть</button>
      ${isAdmin ? '<button type="button" id="avito-status" disabled>Проверить статусы отмеченных</button>' : ""}
      <button type="button" class="primary" id="avito-prepare" disabled>Подготовить объявление</button>
    </div>`;
  document.body.append(dialog);
  const list = dialog.querySelector(".avito-parts");
  const search = dialog.querySelector("input[type=search]");
  const selectedOnly = dialog.querySelector("#avito-selected-only");
  const count = dialog.querySelector("#avito-count");
  const report = dialog.querySelector("#avito-report");
  const statusButton = dialog.querySelector("#avito-status");
  const prepare = dialog.querySelector("#avito-prepare");
  const connectButton = dialog.querySelector("#avito-connect");
  const connection = dialog.querySelector("#avito-connection");
  if (isAdmin) setupCategories(dialog.querySelector("#avito-categories"));
  const selectionKey = "razberi-avito-selection:" + userId;
  const selected = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) || "[]");
    const partIds = new Set(parts.map((part) => part.id));
    for (const id of saved.slice(0, 20)) if (partIds.has(id)) selected.add(id);
  } catch {
    // Selection still works when browser storage is unavailable.
  }
  const results = new Map();
  let busy = false;

  function render() {
    const query = search.value.trim().toLowerCase();
    const matching = parts.filter(
      (part) =>
        (!selectedOnly.checked || selected.has(part.id)) &&
        [part.id, part.name, part.oem, part.category].some((value) =>
          value?.toLowerCase().includes(query),
        ),
    );
    count.textContent = `Отмечено ${selected.size} из 20. Найдено ${matching.length}.`;
    if (matching.length > 100)
      count.textContent += " Для остальных уточните поиск.";
    if (statusButton) statusButton.disabled = busy || !selected.size;
    prepare.disabled = busy || selected.size !== 1;
    list.replaceChildren();
    for (const part of matching.slice(0, 100)) {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const mark = document.createElement("input");
      mark.type = "checkbox";
      mark.checked = selected.has(part.id);
      mark.disabled = busy || (selected.size === 20 && !mark.checked);
      const title = document.createElement("span");
      title.textContent = [part.name, part.id, part.category]
        .filter(Boolean)
        .join(" · ");
      label.append(mark, title);
      row.append(label);
      const missing = requiredDetails(part);
      const readiness = document.createElement("span");
      readiness.className = "hint";
      readiness.textContent = missing.length
        ? "В карточке нужно " + missing.join(", ") + "."
        : "Основные поля заполнены.";
      row.append(readiness);
      const item = results.get(part.id);
      if (item) {
        const detail = document.createElement("span");
        const states = {
          active: "Опубликовано",
          error: "Ошибка Авито",
          reported: "Есть в отчёте Авито",
          unknown: "Нет в последних отчётах Авито",
        };
        detail.textContent =
          states[item.state] + (item.details ? " · " + item.details : "");
        if (item.url) {
          const link = document.createElement("a");
          link.textContent = "Открыть на Авито";
          link.href = item.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          detail.append(" ", link);
        }
        row.append(detail);
      }
      mark.onchange = () => {
        if (mark.checked) selected.add(part.id);
        else selected.delete(part.id);
        try {
          localStorage.setItem(selectionKey, JSON.stringify([...selected]));
        } catch {
          // Keep the current selection for this dialog.
        }
        render();
        [...list.querySelectorAll("input")]
          .find((input) => input.id === mark.id)
          ?.focus();
      };
      mark.id = "avito-mark-" + part.id;
      list.append(row);
    }
    if (!matching.length) {
      const empty = document.createElement("li");
      empty.textContent = "Детали не найдены.";
      list.append(empty);
    }
  }

  if (connectButton)
    connectButton.onclick = async () => {
      connectButton.disabled = true;
      connection.textContent = "Проверяем доступ…";
      try {
        const { state, feedCount } = await (
          await edge("avito-status", { method: "GET" })
        ).json();
        connection.textContent =
          connectionMessages[state] ||
          "Не удалось определить статус подключения.";
        if (Number.isInteger(feedCount))
          connection.textContent += ` Источников в профиле — ${feedCount}.`;
      } catch (error) {
        connection.textContent = error.message;
      } finally {
        connectButton.disabled = false;
      }
    };
  if (statusButton)
    statusButton.onclick = async () => {
      const ids = [...selected];
      busy = true;
      render();
      report.textContent = "Запрашиваем статусы…";
      try {
        const { listings } = await (
          await edge("avito-listing-status", { body: JSON.stringify({ ids }) })
        ).json();
        for (const id of ids) results.set(id, { state: "unknown" });
        for (const listing of listings) results.set(listing.id, listing);
        report.textContent = "Отчёты обновлены.";
      } catch (error) {
        report.textContent = error.message;
      } finally {
        busy = false;
        render();
        statusButton.focus();
      }
    };
  dialog.querySelectorAll("[data-close]").forEach((button) => {
    button.onclick = () => dialog.close();
  });
  prepare.onclick = () => {
    const part = parts.find((item) => selected.has(item.id));
    if (part) showListingDraft(part);
  };
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  search.oninput = selectedOnly.onchange = render;
  render();
  dialog.showModal();
}

function showListingDraft(part) {
  const draft = document.createElement("dialog");
  draft.className = "avito-dialog";
  draft.setAttribute("aria-labelledby", "avito-draft-title");
  draft.innerHTML = `<div class="dialog-head"><h2 id="avito-draft-title">Черновик объявления</h2>
    <button type="button" data-close aria-label="Закрыть">✕</button></div>
    <div class="dialog-body">
      <p class="hint">Скопируйте текст и перенесите данные и фотографии в объявление на Авито.</p>
      <p data-readiness></p>
      <label>Текст объявления<textarea rows="9"></textarea></label>
      <p role="status"></p>
    </div>
    <div class="dialog-actions"><button type="button" data-close>Назад</button>
      <button type="button" class="primary" data-copy>Скопировать текст</button></div>`;
  const missing = requiredDetails(part);
  draft.querySelector("[data-readiness]").textContent = missing.length
    ? "Перед публикацией проверьте карточку: " + missing.join(", ") + "."
    : "Основные поля карточки заполнены.";
  const text = draft.querySelector("textarea");
  text.value = [
    part.name,
    part.price > 0 &&
      reviewStatus(part) === "approved" &&
      "Цена: " + part.price + " ₽",
    part.description?.trim() ||
      [
        part.oem && "OEM: " + part.oem,
        part.condition && "Состояние: " + part.condition,
        part.fitment && "Применимость: " + part.fitment,
      ]
        .filter(Boolean)
        .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  const status = draft.querySelector("[role=status]");
  draft.querySelector("[data-copy]").onclick = async () => {
    try {
      await navigator.clipboard.writeText(text.value);
      status.textContent = "Текст скопирован.";
    } catch {
      text.focus();
      text.select();
      status.textContent = "Текст выделен для копирования.";
    }
  };
  draft.querySelectorAll("[data-close]").forEach((button) => {
    button.onclick = () => draft.close();
  });
  draft.addEventListener("close", () => draft.remove(), { once: true });
  document.body.append(draft);
  draft.showModal();
}

function setupCategories(section) {
  const button = section.querySelector("[data-category-sync]");
  const select = section.querySelector("select");
  const label = select.closest("label");
  const status = section.querySelector("[role=status]");
  const list = section.querySelector("ul");
  let request = 0;

  async function loadCategories() {
    request++;
    button.disabled = select.disabled = true;
    label.hidden = list.hidden = true;
    list.replaceChildren();
    status.textContent = "Загружаем разделы…";
    try {
      const { categories } = await (
        await edge("avito-categories", { method: "GET" })
      ).json();
      const prompt = new Option("Выберите раздел", "");
      const options = categories
        .sort((a, b) => a.name.localeCompare(b.name, "ru"))
        .map(({ name, id }) => new Option(name, id));
      select.replaceChildren(prompt, ...options);
      label.hidden = !options.length;
      status.textContent = options.length
        ? `Разделов запчастей получено — ${options.length}.`
        : "В справочнике не найдены разделы запчастей.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = select.disabled = false;
    }
  }

  button.onclick = loadCategories;
  void loadCategories();

  select.onchange = async () => {
    const current = ++request;
    list.hidden = true;
    list.replaceChildren();
    if (!select.value) {
      status.textContent = "Выберите раздел для просмотра его полей.";
      return;
    }
    status.textContent = "Загружаем правила выбранного раздела…";
    try {
      const { fields } = await (
        await edge("avito-category-fields", {
          method: "GET",
          id: select.value,
        })
      ).json();
      if (current !== request) return;
      for (const field of fields) {
        const item = document.createElement("li");
        item.textContent = `${field.label} (${field.tag})${field.conditional ? " · зависит от других полей" : ""}`;
        list.append(item);
      }
      list.hidden = !fields.length;
      status.textContent = fields.length
        ? "Обязательные и условно обязательные поля XML."
        : "Авито не вернул обязательных полей XML для этого раздела.";
    } catch (error) {
      if (current === request) status.textContent = error.message;
    }
  };
}
