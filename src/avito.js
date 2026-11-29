import { edge } from "./cloud.js";
import { reviewStatus } from "./price-review.js";

const connectionMessages = {
  not_configured: "Добавьте ключи в личном кабинете в разделе «Интеграции».",
  bad_credentials: "Авито отклонил ключи. Проверьте их в разделе «Интеграции».",
  access_denied:
    "Авторизация прошла. У кабинета нет доступа к настройкам автозагрузки.",
  profile_missing:
    "Авторизация прошла. В кабинете Авито ещё нет профиля автозагрузки.",
  disabled: "Авторизация прошла. Автозагрузка в кабинете выключена.",
  enabled: "Авторизация прошла. Автозагрузка в кабинете включена.",
};

export function avitoConnectionMessage(state, feedCount) {
  const message =
    connectionMessages[state] || "Не удалось определить статус подключения.";
  return Number.isInteger(feedCount)
    ? `${message} Источников в профиле — ${feedCount}.`
    : message;
}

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
          ? `<div class="tools"><button type="button" id="avito-connect">Проверить подключение</button><a href="#account/integrations" data-open-integrations>Настройки подключения</a></div><p role="status" id="avito-connection"></p>
      <details id="avito-categories" open><summary>Категории объявлений Авито</summary>
        <button type="button" data-category-sync>Обновить разделы с Авито</button>
        <p role="status">Загрузите актуальные разделы из Авито.</p>
        <div data-category-levels></div>
        <p class="hint" data-category-path hidden></p>
        <div data-category-fields class="form-grid" hidden></div>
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
      ${isAdmin ? '<button type="button" id="avito-status" disabled>Проверить статусы отмеченных</button><button type="button" id="avito-feed" disabled>Добавить в источник</button>' : ""}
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
  const feedButton = dialog.querySelector("#avito-feed");
  let category = null;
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
  if (isAdmin)
    setupCategories(
      dialog.querySelector("#avito-categories"),
      (nextCategory) => {
        category = nextCategory;
        updateActions();
      },
    );

  function updateActions() {
    if (statusButton) statusButton.disabled = busy || !selected.size;
    if (feedButton) feedButton.disabled = busy || !selected.size || !category;
    prepare.disabled = busy || selected.size !== 1;
  }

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
    updateActions();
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
        connection.textContent = avitoConnectionMessage(state, feedCount);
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
  if (feedButton)
    feedButton.onclick = async () => {
      if (!category || !selected.size || busy) return;
      const ids = [...selected];
      const values = {};
      for (const field of dialog.querySelectorAll("[data-avito-field]")) {
        if (!field.reportValidity()) return;
        values[field.name] = field.value.trim();
      }
      if (
        !confirm(
          "Обновить XML-источник «Разбери»? При включённом расписании Авито обработает обновлённый файл автоматически.",
        )
      )
        return;
      busy = true;
      render();
      report.textContent = "Формируем источник и ссылки на фотографии…";
      try {
        const response = await edge("avito-prepare-feed", {
          body: JSON.stringify({ ids, category, values }),
        });
        const { added, total } = await response.json();
        report.textContent = `Подготовлено деталей: ${added}. Всего в источнике: ${total}. Запуск доступен в «Интеграции → Авито».`;
      } catch (error) {
        report.textContent = error.message;
      } finally {
        busy = false;
        render();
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
  const settingsLink = dialog.querySelector("[data-open-integrations]");
  if (settingsLink) settingsLink.onclick = () => dialog.close();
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

function categoryTree(categories) {
  const root = new Map();
  for (const { id, name } of categories) {
    if (!id || typeof name !== "string") continue;
    let children = root;
    let node;
    for (const title of name.split(" → ").filter(Boolean)) {
      if (!children.has(title))
        children.set(title, { title, children: new Map() });
      node = children.get(title);
      children = node.children;
    }
    if (node) node.id = id;
  }
  return root;
}

function setupCategories(section, onCategory) {
  const button = section.querySelector("[data-category-sync]");
  const levels = section.querySelector("[data-category-levels]");
  const path = section.querySelector("[data-category-path]");
  const status = section.querySelector("[role=status]");
  const list = section.querySelector("[data-category-fields]");
  let selection = 0;

  function clearFields() {
    selection++;
    onCategory(null);
    list.hidden = true;
    list.replaceChildren();
    path.hidden = true;
    path.textContent = "";
  }

  function addLevel(branch, parents = []) {
    const depth = parents.length;
    const label = document.createElement("label");
    label.textContent =
      depth === 0 ? "Раздел объявления" : `Подкатегория ${depth}`;
    const select = document.createElement("select");
    const options = [...branch.keys()]
      .sort((a, b) => a.localeCompare(b, "ru"))
      .map((title) => new Option(title, title));
    select.replaceChildren(
      new Option(depth ? "Выберите подкатегорию" : "Выберите раздел", ""),
      ...options,
    );
    label.append(select);
    levels.append(label);

    select.onchange = () => {
      while (label.nextElementSibling) label.nextElementSibling.remove();
      clearFields();
      const node = branch.get(select.value);
      if (!node) {
        status.textContent = depth
          ? "Выберите подкатегорию."
          : "Выберите раздел объявления.";
        return;
      }
      const selected = [...parents, node.title];
      if (node.children.size) {
        status.textContent = "Выберите подкатегорию.";
        addLevel(node.children, selected);
      } else {
        void loadFields(node.id, selected);
      }
    };
  }

  async function loadCategories() {
    clearFields();
    levels.replaceChildren();
    button.disabled = true;
    status.textContent = "Загружаем разделы…";
    try {
      const { categories } = await (
        await edge("avito-categories", { method: "GET" })
      ).json();
      const tree = categoryTree(categories);
      if (tree.size) {
        addLevel(tree);
        status.textContent = "Выберите раздел объявления.";
      } else {
        status.textContent = "В справочнике не найдены разделы запчастей.";
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function loadFields(id, selected) {
    const current = selection;
    path.textContent = selected.join(" → ");
    path.hidden = false;
    status.textContent = "Загружаем правила выбранного раздела…";
    try {
      const { fields } = await (
        await edge("avito-category-fields", { method: "GET", id })
      ).json();
      if (current !== selection) return;
      for (const field of fields) {
        if (field.automatic) continue;
        const label = document.createElement("label");
        label.textContent =
          field.label + (field.conditional ? " (по условиям Авито)" : "");
        const input = document.createElement("input");
        input.name = field.tag;
        input.dataset.avitoField = "";
        input.required = !field.conditional;
        input.maxLength = 800;
        input.value = field.suggested || "";
        if (field.choices?.length) {
          const options = document.createElement("datalist");
          options.id = "avito-values-" + field.tag;
          for (const choice of field.choices)
            options.append(new Option(choice, choice));
          input.setAttribute("list", options.id);
          label.append(options);
        }
        label.append(input);
        list.append(label);
      }
      list.hidden = !list.childElementCount;
      status.textContent = list.childElementCount
        ? "Заполните поля для отмеченных деталей."
        : "Поля объявления будут заполнены из карточки.";
      onCategory(id);
    } catch (error) {
      if (current === selection) status.textContent = error.message;
    }
  }

  button.onclick = loadCategories;
  void loadCategories();
}
