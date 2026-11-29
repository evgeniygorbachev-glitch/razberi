import { changeOwnPassword, edge, profile, rpc } from "./cloud.js";
import { mountPriceInbox } from "./price-review.js";
import { integrationsMarkup, setupAvitoSettings } from "./integrations.js";
import "./account.css";

const roles = { admin: "Администратор", staff: "Сотрудник" };
const roleOptions = `<option value="staff">${roles.staff}</option><option value="admin">${roles.admin}</option>`;
const icons = {
  profile:
    '<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a7 7 0 0 1 14 0v2"/>',
  users:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/>',
  warehouse: '<path d="M3 10l9-6 9 6v10H3zM8 20v-7h8v7m-8-3h8"/>',
  logout: '<path d="M10 20H4V4h6m5 4 4 4-4 4m4-4H9"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shield:
    '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6zM9 12l2 2 4-4"/>',
};
const icon = (name) =>
  `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;

export function mountAccount({
  warehouse,
  trigger,
  logout,
  getParts,
  openPart,
  refreshParts,
}) {
  const isAdmin = profile.role === "admin";
  const panel = document.createElement("main");
  panel.id = "account";
  panel.className = "account";
  panel.hidden = true;
  panel.innerHTML = `
    <aside class="account-sidebar" aria-label="Меню кабинета">
      <div class="account-side-title">Личный кабинет</div>
      <nav aria-label="Разделы кабинета">
        <a href="#account" id="account-profile-link">${icon("profile")} Профиль</a>
        ${isAdmin ? `<a href="#account/users" id="account-users-link">${icon("users")} Пользователи</a>` : ""}
        <a href="#account/prices" id="account-prices-link">${icon("shield")} ${isAdmin ? "Согласование цен" : "Мои заявки"}</a>
        <a href="#account/integrations" id="account-integrations-link">${icon("plus")} Интеграции</a>
        <a href="#" id="account-back">${icon("warehouse")} К складу</a>
      </nav>
      <div class="account-sidebar-bottom">
        <div class="account-sidebar-person"><span class="account-avatar"></span><div><b data-username></b><span>${roles[profile.role]}</span></div></div>
        <button type="button" id="account-logout">${icon("logout")} Выйти</button>
      </div>
    </aside>
    <div class="account-content">
      <section id="account-profile" aria-labelledby="account-title">
        <div class="account-page-head"><div><h1 id="account-title" tabindex="-1">Мой профиль</h1><p>Ваша учётная запись на складе «Разбери».</p></div></div>
        <article class="account-profile-card">
          <div class="account-avatar"></div>
          <div class="account-profile-name"><h2 data-username></h2><span>${roles[profile.role]}</span></div>
          <span class="account-status">Доступ открыт</span>
        </article>
        <section class="account-permissions">
          ${icon("shield")}<div><h2>Права на складе</h2><p>${isAdmin ? "Вы можете вести склад, управлять пользователями, назначать роли и восстанавливать базу из резервной копии." : "Вы можете работать с карточками запчастей, остатками, ценами и продажами."}</p>
          ${isAdmin ? '<a href="#account/users">Открыть список пользователей</a>' : ""}</div>
        </section>
        <section class="account-permissions account-security">
          ${icon("shield")}<div><h2>Безопасность</h2><button type="button" id="change-password">Сменить пароль</button></div>
        </section>
      </section>
      ${integrationsMarkup(isAdmin)}
      <section id="account-prices" aria-labelledby="account-prices-title" hidden></section>
      ${isAdmin ? usersMarkup() : ""}
      <p id="account-feedback" role="status"></p>
    </div>`;
  warehouse.after(panel);
  for (const name of panel.querySelectorAll("[data-username]"))
    name.textContent = profile.username;
  for (const avatar of panel.querySelectorAll(".account-avatar"))
    avatar.textContent = profile.username.slice(0, 2).toUpperCase();

  const feedback = panel.querySelector("#account-feedback");
  panel.querySelector("#account-logout").onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await logout();
    } catch {
      feedback.textContent = "Не удалось выйти. Попробуйте ещё раз.";
    } finally {
      button.disabled = false;
    }
  };
  panel.querySelector("#change-password").onclick = () =>
    showPasswordDialog(feedback);
  setupTelegram(panel.querySelector("#telegram-connection"));
  const integrations = panel.querySelector("#account-integrations");
  const closeAvitoSettings = isAdmin ? setupAvitoSettings(integrations) : null;
  const users = isAdmin ? setupUsers(panel) : null;
  const pricePanel = panel.querySelector("#account-prices");
  const renderPrices = mountPriceInbox(pricePanel, {
    isAdmin,
    currentId: profile.id,
    getParts,
    openPart,
    refreshParts,
  });

  function renderRoute() {
    const wasOpen = !panel.hidden;
    const usersRequested = location.hash === "#account/users";
    const pricesRequested = location.hash === "#account/prices";
    const integrationsRequested = location.hash === "#account/integrations";
    const accountOpen =
      location.hash === "#account" ||
      usersRequested ||
      pricesRequested ||
      integrationsRequested;
    integrations.hidden = !integrationsRequested;
    if (!integrationsRequested) closeAvitoSettings?.();
    const showUsers = accountOpen && usersRequested && isAdmin;
    warehouse.hidden = accountOpen;
    panel.hidden = !accountOpen;
    trigger.classList.toggle("account-trigger-active", accountOpen);
    if (!accountOpen) {
      if (wasOpen) trigger.focus({ preventScroll: true });
      return;
    }
    panel.querySelector("#account-profile").hidden =
      showUsers || pricesRequested || integrationsRequested;
    pricePanel.hidden = !pricesRequested;
    setCurrent(
      panel.querySelector("#account-profile-link"),
      !showUsers && !pricesRequested && !integrationsRequested,
    );
    setCurrent(panel.querySelector("#account-prices-link"), pricesRequested);
    setCurrent(
      panel.querySelector("#account-integrations-link"),
      integrationsRequested,
    );
    if (pricesRequested) renderPrices();
    if (isAdmin) {
      panel.querySelector("#account-users").hidden = !showUsers;
      setCurrent(panel.querySelector("#account-users-link"), showUsers);
      if (showUsers) void users.load();
    }
    const title = panel.querySelector(
      showUsers
        ? "#account-users-title"
        : pricesRequested
          ? "#account-prices-title"
          : integrationsRequested
            ? "#account-integrations-title"
            : "#account-title",
    );
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  trigger.addEventListener("click", () => {
    location.hash = "account";
  });
  window.addEventListener("hashchange", renderRoute);
  renderRoute();
  return () => {
    if (!panel.hidden && !pricePanel.hidden) renderPrices();
  };
}

function setupTelegram(connection) {
  const status = connection.querySelector("[role=status]");
  const issue = connection.querySelector("[data-code]");
  const disconnect = connection.querySelector("[data-disconnect]");
  const field = connection.querySelector("input");
  const instructions = connection.querySelector("[data-instructions]");
  let busy = false;

  async function manage(action) {
    if (busy) return;
    busy = true;
    issue.disabled = disconnect.disabled = true;
    field.value = "";
    field.closest("label").hidden = instructions.hidden = true;
    status.textContent = "Проверяем подключение…";
    try {
      const { linked, code } = await rpc("warehouse_telegram_manage", {
        action,
      });
      status.textContent = linked
        ? "Telegram подключён."
        : "Telegram пока не подключён.";
      issue.hidden = linked;
      disconnect.hidden = !linked;
      if (code) {
        field.value = "/link " + code;
        field.closest("label").hidden = instructions.hidden = false;
        field.focus();
        field.select();
      }
    } catch {
      status.textContent =
        "Настройки Telegram недоступны. Попробуйте обновить страницу.";
    } finally {
      issue.disabled = disconnect.disabled = busy = false;
    }
  }

  connection.ontoggle = () => {
    if (connection.open) void manage("status");
  };
  issue.onclick = () => void manage("issue");
  disconnect.onclick = () => {
    if (confirm("Отвязать Telegram и удалить незавершённый черновик в боте?"))
      void manage("disconnect");
  };
}

function setCurrent(link, current) {
  if (current) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
}

function usersMarkup() {
  return `<section id="account-users" aria-labelledby="account-users-title">
    <div class="account-page-head"><div><h1 id="account-users-title" tabindex="-1">Пользователи</h1><p>Управляйте ролями и доступом сотрудников к складу.</p></div>
      <button type="button" class="primary account-action" id="account-add-user">${icon("plus")} Добавить пользователя</button>
    </div>
    <div class="account-stats" aria-label="Учётные записи">
      <div><span>Всего</span><strong data-count="all">—</strong></div>
      <div><span>Доступ открыт</span><strong data-count="enabled">—</strong></div>
      <div><span>Администраторы</span><strong data-count="admins">—</strong></div>
    </div>
    <div class="account-table-card">
      <div class="account-filters">
        <label class="account-search">${icon("search")}<input type="search" placeholder="Поиск по логину" aria-label="Поиск по логину"></label>
        <select aria-label="Фильтр по роли" id="account-role-filter"><option value="">Все роли</option>${roleOptions}</select>
      </div>
      <div class="account-result" id="account-result" role="status"></div>
      <div class="account-table-wrap"><table class="account-table">
        <thead><tr><th scope="col">Пользователь</th><th scope="col">Роль</th><th scope="col">Доступ</th><th scope="col"><span class="sr-only">Действия</span></th></tr></thead>
        <tbody></tbody>
      </table></div>
      <button type="button" id="account-retry" hidden>Повторить загрузку</button>
    </div>
  </section>`;
}

function setupUsers(panel) {
  const search = panel.querySelector(".account-search input");
  const roleFilter = panel.querySelector("#account-role-filter");
  const table = panel.querySelector(".account-table");
  const rows = table.tBodies[0];
  const result = panel.querySelector("#account-result");
  const feedback = panel.querySelector("#account-feedback");
  const retry = panel.querySelector("#account-retry");
  let users = null;
  let loading = false;

  function render() {
    if (!users) return;
    const query = search.value.trim().toLowerCase();
    const display = users.filter(
      (u) =>
        u.username.toLowerCase().includes(query) &&
        (!roleFilter.value || u.role === roleFilter.value),
    );
    panel.querySelector('[data-count="all"]').textContent = users.length;
    panel.querySelector('[data-count="enabled"]').textContent = users.filter(
      (u) => u.enabled,
    ).length;
    panel.querySelector('[data-count="admins"]').textContent = users.filter(
      (u) => u.role === "admin" && u.enabled,
    ).length;
    table.hidden = !display.length;
    result.hidden = Boolean(display.length);
    result.textContent = users.length
      ? "Пользователей с такими условиями нет."
      : "Пользователей пока нет.";
    rows.replaceChildren(...display.map(userRow));
  }

  function userRow(user) {
    const row = document.createElement("tr");
    row.innerHTML = `<th scope="row"><span class="account-user-name"><span class="account-avatar"></span><span><span class="account-login"></span><span class="account-mobile-role">${roles[user.role] ?? "—"}</span></span></span></th>
      <td>${roles[user.role] ?? "—"}</td>
      <td><span class="account-status ${user.enabled ? "" : "closed"}">${user.enabled ? "Открыт" : "Закрыт"}</span></td><td></td>`;
    row.querySelector(".account-avatar").textContent = user.username
      .slice(0, 2)
      .toUpperCase();
    row.querySelector(".account-login").textContent =
      user.username + (user.id === profile.id ? " (вы)" : "");
    if (user.id !== profile.id) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Настроить";
      button.setAttribute("aria-label", "Настроить " + user.username);
      button.onclick = () => showUserDialog(user);
      const reset = document.createElement("button");
      reset.type = "button";
      reset.textContent = "Сбросить пароль";
      reset.setAttribute("aria-label", "Сбросить пароль для " + user.username);
      reset.onclick = () => showPasswordDialog(feedback, user);
      row.lastElementChild.classList.add("account-user-actions");
      row.lastElementChild.append(button, reset);
    }
    return row;
  }

  async function load() {
    if (loading) return;
    loading = true;
    table.hidden = true;
    retry.hidden = true;
    result.hidden = false;
    result.textContent = "Загружаем пользователей…";
    try {
      users = await rpc("warehouse_list_users");
      render();
    } catch {
      users = null;
      for (const count of panel.querySelectorAll("[data-count]"))
        count.textContent = "—";
      result.textContent = "Не удалось загрузить список пользователей.";
      retry.hidden = false;
    } finally {
      loading = false;
    }
  }

  function showUserDialog(user) {
    const dialog = document.createElement("dialog");
    dialog.className = "account-user-dialog";
    dialog.setAttribute("aria-labelledby", "account-user-title");
    dialog.innerHTML = `<form><div class="dialog-head"><h2 id="account-user-title">${user ? "Настроить доступ" : "Новый пользователь"}</h2><button type="button" class="account-dialog-close" aria-label="Закрыть">×</button></div>
      <div class="dialog-body">
        ${
          user
            ? '<p class="account-edit-name"></p>'
            : `<label>Логин<input name="username" required minlength="3" maxlength="32" pattern="[a-zA-Z][a-zA-Z0-9_\\-]{2,31}" autocomplete="off" autocapitalize="none"></label><p class="hint">От 3 до 32 знаков. Начните с латинской буквы. Допустимы цифры, дефис и подчёркивание.</p>
        <label>Начальный пароль<input name="password" type="password" required minlength="8" maxlength="72" autocomplete="new-password"></label>`
        }
        <label>Роль<select name="role" aria-label="Роль">${roleOptions}</select></label>
        ${user ? '<label>Доступ<select name="enabled" aria-label="Доступ"><option value="true">Открыт</option><option value="false">Закрыт</option></select></label>' : ""}
        <p role="alert" class="account-dialog-error"></p>
      </div>
      <div class="dialog-actions"><button type="button" class="account-dialog-cancel">Отмена</button><button class="primary">${user ? "Сохранить права" : "Создать пользователя"}</button></div></form>`;
    document.body.append(dialog);
    const form = dialog.querySelector("form");
    if (user) {
      dialog.querySelector(".account-edit-name").textContent = user.username;
      form.elements.role.value = user.role;
      form.elements.enabled.value = String(user.enabled);
    }
    let pending = false;
    dialog.querySelectorAll('button[type="button"]').forEach((button) => {
      button.onclick = () => {
        if (!pending) dialog.close();
      };
    });
    dialog.addEventListener("cancel", (event) => {
      if (pending) event.preventDefault();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    form.onsubmit = async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const errorBox = dialog.querySelector("[role=alert]");
      errorBox.textContent = "";
      pending = true;
      for (const control of form.elements) control.disabled = true;
      try {
        if (user) {
          await rpc("warehouse_set_user", {
            user_id: user.id,
            new_role: data.role,
            new_enabled: data.enabled === "true",
          });
        } else {
          data.username = data.username.trim().toLowerCase();
          await edge("create-user", { body: JSON.stringify(data) });
        }
        form.reset();
        dialog.close();
        feedback.textContent = user
          ? "Права пользователя сохранены."
          : "Учётная запись создана.";
        await load();
      } catch (error) {
        errorBox.textContent =
          error.message || "Не удалось сохранить пользователя.";
      } finally {
        pending = false;
        for (const control of form.elements) control.disabled = false;
      }
    };
    feedback.textContent = "";
    dialog.showModal();
  }

  search.addEventListener("input", render);
  roleFilter.addEventListener("change", render);
  retry.onclick = load;
  panel.querySelector("#account-add-user").onclick = () => showUserDialog();
  return { load };
}

function showPasswordDialog(feedback, user) {
  const dialog = document.createElement("dialog");
  dialog.className = "account-user-dialog";
  dialog.setAttribute("aria-labelledby", "account-password-title");
  dialog.innerHTML = `<form>
    <div class="dialog-head"><h2 id="account-password-title">${user ? "Сброс пароля" : "Сменить пароль"}</h2><button type="button" aria-label="Закрыть">×</button></div>
    <div class="dialog-body">
      ${user ? '<p class="account-edit-name"></p><p class="hint">Задайте новый пароль и передайте его сотруднику лично. Сотрудник сможет сменить пароль в своём профиле.</p>' : '<label>Текущий пароль<input type="password" name="current" autocomplete="current-password" required></label>'}
      <label>Новый пароль<input type="password" name="password" autocomplete="new-password" minlength="8" maxlength="72" required></label>
      <label>Повторите пароль<input type="password" name="repeat" autocomplete="new-password" required></label>
      <p class="account-dialog-error" role="alert"></p>
    </div><div class="dialog-actions"><button type="button">Отмена</button><button class="primary">${user ? "Сбросить пароль" : "Сохранить пароль"}</button></div></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const errorBox = dialog.querySelector("[role=alert]");
  if (user)
    dialog.querySelector(".account-edit-name").textContent = user.username;
  let busy = false;
  dialog.querySelectorAll("[type=button]").forEach((button) => {
    button.onclick = () => {
      if (!busy) dialog.close();
    };
  });
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener(
    "close",
    () => {
      form.reset();
      dialog.remove();
    },
    { once: true },
  );
  form.onsubmit = async (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    const password = fields.get("password");
    if (password !== fields.get("repeat")) {
      errorBox.textContent = "Пароли не совпадают.";
      form.elements.repeat.focus();
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      errorBox.textContent = "Пароль слишком длинный.";
      form.elements.password.focus();
      return;
    }
    errorBox.textContent = "";
    busy = true;
    for (const control of form.elements) control.disabled = true;
    try {
      if (user) {
        await edge("reset-password", {
          body: JSON.stringify({ userId: user.id, password }),
        });
      } else {
        await changeOwnPassword(fields.get("current"), password);
      }
      dialog.close();
      feedback.textContent = user
        ? "Пароль сотрудника обновлён."
        : "Пароль обновлён.";
    } catch (error) {
      errorBox.textContent = error.message;
    } finally {
      busy = false;
      for (const control of form.elements) control.disabled = false;
    }
  };
  dialog.showModal();
}
