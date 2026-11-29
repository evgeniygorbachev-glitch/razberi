export const reviewLabels = {
  draft: "Не отправлена",
  pending: "На согласовании",
  approved: "Согласована",
  rejected: "Не согласована",
};

export function reviewStatus(part) {
  const review = part.priceReview;
  return review &&
    review.amount === part.price &&
    Object.hasOwn(reviewLabels, review.status)
    ? review.status
    : "draft";
}

export function priceReviewMarkup(part, esc, money, admin) {
  const status = reviewStatus(part);
  const review = status !== "draft" ? part.priceReview : null;
  const editable = part.status !== "Продана";
  const questions = [
    review?.submittedBy ? `Отправил: ${esc(review.submittedBy.username)}` : "",
    review?.decidedBy
      ? `Решение: ${esc(review.decidedBy.username)} · ${date(review.decidedAt)}`
      : "",
    review?.reason ? `Причина возврата: ${esc(review.reason)}` : "",
    review?.proposed ? `Предложенная сумма: ${money(review.proposed)}` : "",
  ].filter(Boolean);
  return `<section class="review-card" aria-label="Согласование цены">
    <p class="review-state ${status}">${reviewLabels[status]}</p>
    ${questions.map((text) => `<p class="hint">${text}</p>`).join("")}
    ${editable && ["draft", "rejected"].includes(status) && part.price > 0 ? '<button type="button" data-review-action="submit">Отправить цену на согласование</button>' : ""}
    ${editable && status === "draft" && !(part.price > 0) ? '<p class="hint">Укажите цену больше нуля, чтобы отправить её на согласование.</p>' : ""}
    ${editable && status !== "approved" ? '<p class="hint">Продажу можно оформить после согласования цены.</p>' : ""}
    ${
      editable && admin && status === "pending"
        ? `
      <button type="button" class="primary" data-review-action="approve">Согласовать ${money(review.amount)}</button>
      <details><summary>Вернуть на доработку</summary><form data-review-form="reject">
        <label>Причина возврата<textarea name="reason" maxlength="500" required></textarea></label>
        <label>Другая цена, ₽ (необязательно)<input type="number" name="proposed" min="0.01" max="999999999" step="0.01"></label>
        <button type="submit">Вернуть на доработку</button>
      </form></details>`
        : ""
    }
    ${
      part.priceHistory?.length
        ? `<details><summary>История согласований</summary><ul>
      ${[...part.priceHistory]
        .reverse()
        .map(
          (
            item,
          ) => `<li><strong>${money(item.amount)} · ${reviewLabels[item.status]}</strong>
        <p class="hint">${date(item.decidedAt)} · ${esc(item.decidedBy?.username)}${item.reason ? " · " + esc(item.reason) : ""}</p></li>`,
        )
        .join("")}
    </ul></details>`
        : ""
    }
    ${status === "approved" ? discountMarkup(part, esc, money, admin, editable) : ""}
  </section>`;
}

function discountMarkup(part, esc, money, admin, editable) {
  const discount = part.discountReview;
  const pending = discount?.status === "pending";
  const decisions = {
    approved: "Согласовано",
    rejected: "Отклонено",
    closed: "Закрыто",
  };
  const current = discount
    ? `<p class="review-state ${esc(discount.status)}">${pending ? "Снижение на согласовании" : (decisions[discount.status] ?? "")}</p>
    <p class="hint">${money(discount.from)} → ${money(discount.proposed)} · ${esc(discount.submittedBy?.username)}</p>
    <p class="hint">Причина: ${esc(discount.reason)}</p>
    ${discount.decisionComment ? `<p class="hint">Решение: ${esc(discount.decisionComment)}</p>` : ""}`
    : "";
  if (!editable && !discount) return "";
  return `<div class="discount-card">
    <h3>Снижение цены</h3>
    ${current}
    ${
      editable && !pending
        ? `<details><summary>Предложить снижение</summary><form data-review-form="discount-submit">
      <label>Новая цена, ₽<input type="number" name="proposed" min="0.01" max="${Math.max(0, Math.round(part.price * 100) - 1) / 100}" step="0.01" required></label>
      <label>Причина снижения<textarea name="reason" maxlength="500" required></textarea></label>
      <button type="submit">Отправить заявку</button>
    </form></details>`
        : ""
    }
    ${
      editable && pending && admin
        ? `<button type="button" class="primary" data-review-action="discount-approve">Согласовать снижение до ${money(discount.proposed)}</button>
      <details><summary>Отклонить снижение</summary><form data-review-form="discount-reject">
        <label>Причина отказа<textarea name="reason" maxlength="500" required></textarea></label>
        <button type="submit">Отклонить заявку</button>
      </form></details>`
        : ""
    }
    ${
      part.discountHistory?.length
        ? `<details><summary>История снижений</summary><ul>
      ${[...part.discountHistory]
        .reverse()
        .map(
          (
            item,
          ) => `<li>${money(item.from)} → ${money(item.proposed)} · ${decisions[item.status] ?? "—"}
        <p class="hint">${date(item.decidedAt)} · ${esc(item.decidedBy?.username)}${item.decisionComment ? " · " + esc(item.decisionComment) : ""}</p></li>`,
        )
        .join("")}
    </ul></details>`
        : ""
    }
  </div>`;
}

function date(value) {
  return value ? new Date(value).toLocaleString("ru-RU") : "—";
}

export function mountPriceInbox(
  panel,
  { isAdmin, currentId, getParts, openPart, refreshParts },
) {
  panel.innerHTML = `<div class="account-page-head"><div>
    <h1 id="account-prices-title" tabindex="-1">${isAdmin ? "Согласование цен" : "Мои заявки"}</h1>
    <p>${isAdmin ? "Проверяйте предложенные цены и возвращайте карточки с комментарием." : "Следите за решениями по деталям, которые вы добавили или отправили."}</p>
    </div><button type="button" id="review-refresh">Обновить</button></div>
    <div class="account-table-card">
      <label class="review-filter">Статус цены<select id="review-filter"><option value="">Все статусы</option>
        ${Object.entries(reviewLabels)
          .map(([key, label]) => `<option value="${key}">${label}</option>`)
          .join("")}</select></label>
      <p id="review-feedback" role="status"></p>
      <ul class="review-list"></ul>
    </div>`;
  const list = panel.querySelector(".review-list");
  const filter = panel.querySelector("#review-filter");
  const feedback = panel.querySelector("#review-feedback");
  const format = new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
  });
  if (isAdmin) filter.value = "pending";

  function render() {
    const parts = getParts()
      .filter((part) => {
        const status = reviewStatus(part);
        const mine =
          part.createdBy?.id === currentId ||
          part.priceReview?.submittedBy?.id === currentId ||
          part.discountReview?.submittedBy?.id === currentId ||
          part.discountHistory?.some(
            (item) => item.submittedBy?.id === currentId,
          ) ||
          part.priceHistory?.some((item) => item.submittedBy?.id === currentId);
        return (
          (isAdmin || mine) &&
          (!filter.value ||
            filter.value === status ||
            (filter.value === "pending" &&
              part.discountReview?.status === "pending"))
        );
      })
      .sort(
        (a, b) =>
          (Date.parse(b.priceReview?.submittedAt) || b.createdAt) -
          (Date.parse(a.priceReview?.submittedAt) || a.createdAt),
      );

    feedback.textContent = parts.length
      ? `Деталей: ${parts.length}`
      : "По этому статусу деталей пока нет.";
    list.replaceChildren(
      ...parts.map((part) => {
        const status = reviewStatus(part);
        const item = document.createElement("li");
        const info = document.createElement("div");
        const name = document.createElement("strong");
        const details = document.createElement("p");
        name.textContent = part.name;
        details.className = "hint";
        const pendingDiscount = part.discountReview?.status === "pending";
        const sender = (
          pendingDiscount ? part.discountReview : part.priceReview
        )?.submittedBy?.username;
        details.textContent = [
          part.id,
          part.price > 0 ? format.format(part.price) : "Цена не указана",
          pendingDiscount
            ? "Снижение до " + format.format(part.discountReview.proposed)
            : "",
          sender,
        ]
          .filter(Boolean)
          .join(" · ");
        info.append(name, details);
        const badge = document.createElement("span");
        badge.className =
          "review-state " + (pendingDiscount ? "pending" : status);
        badge.textContent = pendingDiscount
          ? "Снижение на согласовании"
          : reviewLabels[status];
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Открыть";
        button.setAttribute("aria-label", "Открыть " + part.name);
        button.onclick = () => openPart(part.id);
        item.append(info, badge, button);
        return item;
      }),
    );
  }

  filter.onchange = render;
  panel.querySelector("#review-refresh").onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await refreshParts();
      render();
    } catch {
      feedback.textContent = "Не удалось обновить заявки. Попробуйте ещё раз.";
    } finally {
      button.disabled = false;
    }
  };
  return render;
}
