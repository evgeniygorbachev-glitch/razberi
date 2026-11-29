import "./style.css";
import {
  cloud,
  emailFor,
  enter,
  hasIncompleteCloudConfig,
  localMode,
  refreshCatalog,
} from "./cloud.js";

const root = document.querySelector("#app");
async function start() {
  if (hasIncompleteCloudConfig && !localMode) {
    root.textContent = "Настройки общего склада заполнены не полностью.";
    return;
  }
  if (!cloud) {
    await import("./main.js");
    return;
  }
  const {
    data: { session },
  } = await cloud.auth.getSession();
  if (session) {
    try {
      await enter();
      await refreshCatalog();
      await import("./main.js");
      return;
    } catch (error) {
      await cloud.auth.signOut({ scope: "local" });
      login(error.message);
      return;
    }
  }
  login();
}
function login(message = "") {
  root.innerHTML = `<main class="login"><h1>Разбери</h1><p>Вход в общий склад</p>
    <form><label>Логин или email<input name="username" autocomplete="username" autocapitalize="none" required></label>
    <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
    <p role="alert"></p><button class="primary">Войти</button></form><p><a href="?local=1">Открыть прежнюю базу в этом браузере</a></p></main>`;
  const form = root.querySelector("form");
  const alert = form.querySelector("[role=alert]");
  alert.textContent = message;
  form.onsubmit = async (event) => {
    event.preventDefault();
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
      if (error)
        throw Error("Не удалось войти. Проверьте логин или email и пароль.");
      await enter();
      await refreshCatalog();
      form.reset();
      await import("./main.js");
    } catch (error) {
      await cloud.auth.signOut({ scope: "local" });
      alert.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
start().catch(() => {
  root.textContent = "Не удалось открыть склад. Обновите страницу.";
});
