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
        <button type="button" data-avito-edit aria-expanded="false" aria-controls="avito-credentials-form">Добавить или заменить ключи</button>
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
      <section class="avito-setup" aria-labelledby="avito-profile-title">
        <h3 id="avito-profile-title">Автозагрузка объявлений</h3>
        <p role="status" data-avito-profile-status></p>
        <button type="button" data-avito-profile-load>Загрузить настройки Авито</button>
        <form data-avito-profile-form hidden>
          <div class="form-grid">
            <label>Почта для отчётов<input name="email" type="email" maxlength="254" required></label>
            <div><p class="hint" data-avito-account-id></p><label class="avito-toggle"><input name="enabled" type="checkbox"> Включить автозагрузку</label></div>
          </div>
          <h4>Источники объявлений</h4>
          <ul data-avito-feeds></ul>
          <label class="avito-toggle"><input name="attach" type="checkbox"> Подключить источник «Разбери»</label>
          <p class="hint">Подключённые источники сохраняются. Ручной запуск из склада доступен, когда «Разбери» — единственный источник.</p>
          <h4>Расписание по Москве</h4>
          <div data-avito-schedule></div>
          <button type="button" data-avito-add-schedule>Добавить период</button>
          <label class="avito-toggle" data-avito-agreement hidden><input name="agreement" type="checkbox"> Принимаю <a href="https://support.avito.ru/articles/203867776" target="_blank" rel="noopener noreferrer">правила автозагрузки Авито</a></label>
          <p class="form-error" role="alert" data-avito-profile-error></p>
          <div class="tools"><button type="submit" class="primary">Сохранить настройки Авито</button></div>
        </form>
        <h4>Отправка объявлений</h4>
        <div class="tools"><button type="button" data-open-catalog-avito>Подготовить объявления из склада</button>
          <button type="button" data-avito-start disabled>Запустить автозагрузку</button></div>
        <p role="status" data-avito-run-status></p>
      </section>
    </section>`
        : '<section class="account-integration"><h2>Авито</h2><p>Общие настройки подключения доступны администратору склада.</p></section>'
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
  const form = section.querySelector("#avito-credentials-form");
  const loadProfile = setupAutoloadSettings(
    section.querySelector(".avito-setup"),
  );
  const errorBox = form.querySelector("[data-avito-error]");

  function closeForm() {
    form.reset();
    form.hidden = true;
    errorBox.textContent = "";
    edit.setAttribute("aria-expanded", "false");
  }

  async function checkConnection() {
    check.disabled = edit.disabled = true;
    status.textContent = "Проверяем подключение…";
    try {
      const response = await edge("avito-status", { method: "GET" });
      const { state, feedCount } = await response.json();
      status.textContent = avitoConnectionMessage(state, feedCount);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = edit.disabled = false;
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
      void loadProfile();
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

const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function setupAutoloadSettings(panel) {
  const form = panel.querySelector("form");
  const load = panel.querySelector("[data-avito-profile-load]");
  const status = panel.querySelector("[data-avito-profile-status]");
  const errorBox = panel.querySelector("[data-avito-profile-error]");
  const schedule = panel.querySelector("[data-avito-schedule]");
  const launch = panel.querySelector("[data-avito-start]");
  const runStatus = panel.querySelector("[data-avito-run-status]");
  let readyToLaunch = false;
  let saving = false;

  function addPeriod(period) {
    const row = document.createElement("fieldset");
    row.className = "avito-period";
    row.innerHTML = `<legend>Период выгрузки</legend>
      <div class="avito-days">${days.map((day, index) => `<label class="avito-toggle"><input type="checkbox" name="day" value="${index}">${day}</label>`).join("")}</div>
      <div class="form-grid">
        <label>Часы через запятую (0–23)<input name="hours" required placeholder="9, 15"></label>
        <label>Лимит объявлений<input name="rate" type="number" min="1" max="100000" required></label>
      </div>
      <button type="button" data-remove-period>Удалить период</button>`;
    for (const day of row.querySelectorAll("[name=day]"))
      day.checked = period.weekdays.includes(Number(day.value));
    row.querySelector("[name=hours]").value = period.time_slots.join(", ");
    row.querySelector("[name=rate]").value = period.rate;
    row.querySelector("[data-remove-period]").onclick = () => row.remove();
    schedule.append(row);
  }

  function show(settings) {
    form.hidden = false;
    form.elements.email.value = settings.email;
    form.elements.enabled.checked = settings.enabled;
    form.elements.agreement.checked = false;
    const agreement = form.querySelector("[data-avito-agreement]");
    agreement.hidden = settings.exists;
    form.elements.agreement.required = !settings.exists;
    const own = settings.feeds.some((feed) => feed.managed);
    form.elements.attach.checked = !own;
    form.elements.attach.closest("label").lastChild.textContent = own
      ? " Обновить ссылку источника «Разбери»"
      : " Подключить источник «Разбери»";
    form.querySelector("[data-avito-account-id]").textContent =
      "Кабинет Авито № " + settings.account;
    const feedList = form.querySelector("[data-avito-feeds]");
    feedList.replaceChildren();
    for (const feed of settings.feeds) {
      const item = document.createElement("li");
      item.textContent =
        feed.name + (feed.managed ? " · управляется из склада" : "");
      feedList.append(item);
    }
    if (!settings.feeds.length) {
      const item = document.createElement("li");
      item.textContent = "Источники пока не подключены.";
      feedList.append(item);
    }
    readyToLaunch = own && settings.feeds.length === 1;
    launch.disabled = !readyToLaunch;
    schedule.replaceChildren();
    settings.schedule.forEach(addPeriod);
  }

  async function loadProfile() {
    if (saving) return;
    load.disabled = true;
    status.textContent = "Запрашиваем настройки…";
    errorBox.textContent = "";
    try {
      const response = await edge("avito-profile", { method: "GET" });
      show(await response.json());
      status.textContent = "Настройки Авито загружены.";
    } catch (error) {
      status.textContent = error.message;
      readyToLaunch = false;
      form.hidden = launch.disabled = true;
    } finally {
      load.disabled = false;
    }
  }

  load.onclick = loadProfile;
  panel.querySelector("[data-avito-add-schedule]").onclick = () => {
    if (schedule.children.length < 24)
      addPeriod({ weekdays: [0, 1, 2, 3, 4, 5, 6], time_slots: [9], rate: 20 });
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving) return;
    errorBox.textContent = "";
    const periods = Array.from(schedule.children, (row) => ({
      weekdays: [...row.querySelectorAll("[name=day]:checked")].map((day) =>
        Number(day.value),
      ),
      time_slots: [
        ...new Set(
          row
            .querySelector("[name=hours]")
            .value.split(",")
            .map((value) =>
              /^\s*\d{1,2}\s*$/.test(value) ? Number(value) : -1,
            ),
        ),
      ],
      rate: Number(row.querySelector("[name=rate]").value),
    }));
    if (
      periods.some(
        (period) =>
          !period.weekdays.length ||
          period.time_slots.some((hour) => hour < 0 || hour > 23),
      )
    ) {
      errorBox.textContent =
        "Для каждого периода выберите дни и часы от 0 до 23.";
      return;
    }
    const payload = {
      email: form.elements.email.value.trim(),
      enabled: form.elements.enabled.checked,
      attach: form.elements.attach.checked,
      agreement: form.elements.agreement.checked,
      schedule: periods,
    };
    saving = true;
    launch.disabled = load.disabled = true;
    const controls = Array.from(form.elements).filter(
      (control) => !control.disabled,
    );
    controls.forEach((control) => (control.disabled = true));
    status.textContent = "Сохраняем настройки в Авито…";
    try {
      const response = await edge("avito-profile", {
        body: JSON.stringify(payload),
      });
      show(await response.json());
      status.textContent = "Авито подтвердил сохранение настроек.";
    } catch (error) {
      errorBox.textContent = error.message;
      status.textContent = "Сохранение не подтверждено.";
    } finally {
      saving = load.disabled = false;
      launch.disabled = !readyToLaunch;
      controls.forEach((control) => (control.disabled = false));
    }
  };
  launch.onclick = async () => {
    if (
      !readyToLaunch ||
      !confirm(
        "Запустить выгрузку всех объявлений источника «Разбери»? Авито может применить условия вашего тарифа и списать плату за размещение.",
      )
    )
      return;
    launch.disabled = true;
    runStatus.textContent = "Запускаем автозагрузку…";
    try {
      await edge("avito-start-upload", {
        body: JSON.stringify({ confirm: true }),
      });
      runStatus.textContent =
        "Авито принял выгрузку. Результат появится в отчётах.";
    } catch (error) {
      runStatus.textContent = error.message;
    } finally {
      launch.disabled = !readyToLaunch;
    }
  };
  return loadProfile;
}
