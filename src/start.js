import "./style.css";
import { mountWarehouse } from "./main.js";
import {
  cloud,
  emailFor,
  enter,
  hasIncompleteCloudConfig,
  localMode,
  refreshCatalog,
  WarehouseAccessError,
  warehouseSession,
  WarehouseSessionExpired,
} from "./cloud.js";

const root = document.querySelector("#app");
const localLink =
  '<p><a href="?local=1">Открыть прежнюю базу в этом браузере</a></p>';
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker
    .register(new URL("./sw.js", document.baseURI))
    .catch((error) =>
      console.warn("Не удалось подготовить работу без интернета.", error),
    );
}

async function start() {
  if (hasIncompleteCloudConfig && !localMode) {
    root.textContent = "Настройки общего склада заполнены не полностью.";
    return;
  }
  if (!cloud) {
    mountWarehouse();
    return;
  }
  await openCloudWarehouse();
}

async function loadCloudWarehouse() {
  await enter();
  await refreshCatalog();
}

async function openCloudWarehouse() {
  root.innerHTML =
    '<main class="login"><h1>Разбери</h1><p role="status">Открываем общий склад…</p></main>';
  try {
    if (!navigator.onLine) {
      retryConnection("Для входа в общий склад подключитесь к интернету.");
      return;
    }
    if (!(await warehouseSession())) {
      login();
      return;
    }
    try {
      await loadCloudWarehouse();
    } catch (error) {
      if (!(error instanceof WarehouseSessionExpired)) throw error;
      if (!(await warehouseSession({ refresh: true }))) throw error;
      await loadCloudWarehouse();
    }
    mountWarehouse();
  } catch (error) {
    if (error instanceof WarehouseSessionExpired) {
      login(error.message);
      return;
    }
    retryConnection(
      error instanceof WarehouseAccessError
        ? error.message
        : "Не удалось подключиться к общему складу. Проверьте интернет и повторите попытку.",
    );
  }
}

function retryConnection(message) {
  root.innerHTML = `<main class="login"><h1>Разбери</h1><p role="alert"></p>
    <div class="tools"><button id="retry-warehouse" class="primary">Повторить подключение</button>
    <button id="switch-account">Войти под другой учётной записью</button></div>${localLink}</main>`;
  const alert = root.querySelector("[role=alert]");
  alert.textContent = message;
  root.querySelector("#retry-warehouse").onclick = () =>
    void openCloudWarehouse();
  root.querySelector("#switch-account").onclick = async () => {
    try {
      const { error } = await cloud.auth.signOut({ scope: "local" });
      if (error) throw error;
      login();
    } catch {
      alert.textContent = "Не удалось завершить вход. Попробуйте ещё раз.";
    }
  };
}

function login(message = "") {
  root.innerHTML = `<main class="login"><h1>Разбери</h1><p>Вход в общий склад</p>
    <form><label>Логин или email<input name="username" autocomplete="username" autocapitalize="none" required></label>
    <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
    <p role="alert"></p><button class="primary">Войти</button></form>${localLink}</main>`;
  const form = root.querySelector("form");
  const alert = form.querySelector("[role=alert]");
  alert.textContent = message;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!navigator.onLine) {
      alert.textContent = "Подключитесь к интернету для входа в общий склад.";
      return;
    }
    const fields = new FormData(form);
    const button = event.submitter;
    button.disabled = true;
    alert.textContent = "";
    try {
      const { error } = await cloud.auth.signInWithPassword({
        email: emailFor(fields.get("username")),
        password: fields.get("password"),
      });
      if (error?.code === "email_not_confirmed")
        throw Error("Почта ещё не подтверждена в Supabase.");
      if (error?.code === "invalid_credentials")
        throw Error("Не удалось войти. Проверьте логин или email и пароль.");
      if (error?.status === 429)
        throw Error("Слишком много попыток входа. Попробуйте чуть позже.");
      if (error)
        throw Error("Не удалось войти. Попробуйте ещё раз через минуту.");
      form.reset();
      await openCloudWarehouse();
    } catch (error) {
      alert.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

start().catch(() => {
  root.textContent = "Не удалось открыть склад. Обновите страницу.";
});
