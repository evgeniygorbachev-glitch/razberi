import { edge } from "./cloud.js";
import { avitoConnectionMessage } from "./avito.js";

export function integrationsMarkup(isAdmin) {
  return `<section id="account-integrations" aria-labelledby="account-integrations-title" hidden>
    <div class="account-page-head"><div><h1 id="account-integrations-title" tabindex="-1">Интеграции</h1>
      <p>Подключение сервисов к складу «Разбери».</p></div></div>
    ${
      isAdmin
        ? `<section class="account-integration" aria-labelledby="avito-settings-title">
      <h2 id="avito-settings-title">Авито</h2>
      <p>Ключи используются для загрузки разделов и проверки статусов объявлений.</p>
      <div class="tools">
        <button type="button" data-avito-check>Проверить подключение</button>
        <button type="button" data-avito-edit aria-expanded="false" aria-controls="avito-credentials-form">Заменить ключи</button>
      </div>
      <p data-avito-status role="status"></p>
      <form id="avito-credentials-form" hidden>
        <div class="form-grid">
          <label>Client ID<input name="clientId" required minlength="8" maxlength="256" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
          <label>Client Secret<input type="password" name="clientSecret" required minlength="8" maxlength="256" autocomplete="new-password"></label>
        </div>
        <p class="hint">Возьмите новую пару ключей в разделе «Интеграции и API» вашего кабинета Авито.</p>
        <p class="form-error" data-avito-error role="alert"></p>
        <div class="tools"><button type="button" data-avito-cancel>Отмена</button>
          <button type="submit" class="primary">Проверить и сохранить</button></div>
      </form>
    </section>`
        : ""
    }
    <section class="account-integration" aria-labelledby="telegram-settings-title">
      <h2 id="telegram-settings-title">Telegram</h2>
      <p>Привяжите свой Telegram для приёмки запчастей с телефона.</p>
      <details id="telegram-connection"><summary>Настроить подключение</summary>
        <p role="status"></p>
        <div class="tools"><button type="button" data-code hidden>Получить код</button>
        <button type="button" data-disconnect hidden>Отвязать Telegram</button></div>
        <label hidden>Команда для бота<input type="text" readonly spellcheck="false"></label>
        <p class="hint" data-instructions hidden>Скопируйте команду и отправьте её боту склада в личном чате. Код действует 10 минут.</p>
      </details>
    </section>
  </section>`;
}

export function setupAvitoSettings(section) {
  const check = section.querySelector("[data-avito-check]");
  const edit = section.querySelector("[data-avito-edit]");
  const status = section.querySelector("[data-avito-status]");
  const form = section.querySelector("form");
  const errorBox = form.querySelector("[data-avito-error]");

  function closeForm() {
    form.reset();
    form.hidden = true;
    errorBox.textContent = "";
    edit.setAttribute("aria-expanded", "false");
  }

  async function checkConnection() {
    check.disabled = true;
    status.textContent = "Проверяем подключение…";
    try {
      const response = await edge("avito-status", { method: "GET" });
      const { state, feedCount } = await response.json();
      status.textContent = avitoConnectionMessage(state, feedCount);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = false;
    }
  }

  check.onclick = checkConnection;
  edit.onclick = () => {
    if (form.hidden) {
      form.hidden = false;
      edit.setAttribute("aria-expanded", "true");
      form.elements.clientId.focus();
    } else {
      closeForm();
    }
  };
  form.querySelector("[data-avito-cancel]").onclick = () => {
    closeForm();
    edit.focus();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    const credentials = {
      clientId: fields.get("clientId").trim(),
      clientSecret: fields.get("clientSecret").trim(),
    };
    const controls = [...form.elements, edit, check];
    controls.forEach((control) => (control.disabled = true));
    status.textContent = "Проверяем новые ключи в Авито…";
    errorBox.textContent = "";
    try {
      await edge("avito-credentials", { body: JSON.stringify(credentials) });
      closeForm();
      status.textContent = "Ключи сохранены. Авито подтвердил доступ к API.";
    } catch (error) {
      form.elements.clientSecret.value = "";
      errorBox.textContent = error.message;
      status.textContent = "Подключение ожидает подтверждения ключей.";
    } finally {
      controls.forEach((control) => (control.disabled = false));
    }
  };
  return closeForm;
}
