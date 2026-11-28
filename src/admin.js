import { edge, profile, rpc } from "./cloud.js";

export async function openAdmin() {
  const old = document.querySelector("#admin-dialog");
  if (old) return;
  const dialog = document.createElement("dialog");
  dialog.id = "admin-dialog";
  dialog.innerHTML = `<div class="dialog-head"><h2>Пользователи склада</h2><button id="close-admin" aria-label="Закрыть">✕</button></div>
    <div class="dialog-body"><form id="new-user"><div class="form-grid">
    <label>Логин<input name="username" required minlength="3" maxlength="32" autocomplete="off"></label>
    <label>Пароль<input name="password" type="password" required minlength="8" maxlength="72" autocomplete="new-password"></label>
    <label>Роль<select name="role"><option value="staff">Сотрудник</option><option value="admin">Администратор</option></select></label>
    </div><p><button class="primary">Создать пользователя</button></p></form><p role="status"></p><div id="users"></div></div>`;
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.querySelector("#close-admin").onclick = () => dialog.close();
  const status = dialog.querySelector("[role=status]");
  async function run(button, action) {
    button.disabled = true;
    status.textContent = "";
    try {
      await action();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
  async function list() {
    const users = await rpc("warehouse_list_users");
    dialog.querySelector("#users").replaceChildren(
      ...users.map((user) => {
        const form = document.createElement("form");
        form.className = "admin-user";
        form.innerHTML = `<strong></strong><label>Роль<select name="role"><option value="staff">Сотрудник</option><option value="admin">Администратор</option></select></label>
        <label>Доступ<select name="enabled"><option value="true">Открыт</option><option value="false">Закрыт</option></select></label>
        <button>Сохранить права</button>`;
        form.querySelector("strong").textContent = user.username;
        form.elements.role.value = user.role;
        form.elements.enabled.value = String(user.enabled);
        if (user.id === profile.id) {
          form.querySelector("strong").textContent += " (вы)";
          for (const control of form.elements) control.disabled = true;
        }
        form.onsubmit = (event) => {
          event.preventDefault();
          run(event.submitter, async () => {
            await rpc("warehouse_set_user", {
              user_id: user.id,
              new_role: form.elements.role.value,
              new_enabled: form.elements.enabled.value === "true",
            });
            await list();
            status.textContent = "Права сохранены";
          });
        };
        return form;
      }),
    );
  }
  const createForm = dialog.querySelector("#new-user");
  createForm.onsubmit = (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const data = Object.fromEntries(new FormData(createForm));
      data.username = data.username.trim().toLowerCase();
      await edge("create-user", { body: JSON.stringify(data) });
      createForm.reset();
      await list();
      status.textContent = "Учётная запись создана";
    });
  };
  dialog.showModal();
  try {
    await list();
  } catch (error) {
    status.textContent = error.message;
  }
}
