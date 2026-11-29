import Papa from "papaparse";

const columns = {
  id: ["артикул", "id"],
  name: ["название", "наименование", "name"],
  price: ["цена", "цена, ₽", "price"],
  status: ["статус", "status"],
  oem: ["oem", "oem-номер"],
  cross: ["кросс-номера", "cross"],
  fitment: ["применимость", "fitment"],
  donor: ["донор", "donor"],
  location: ["место", "полка", "место хранения", "location"],
  condition: ["состояние", "condition"],
  description: ["описание", "description"],
};

export async function readPartsCsv(file, existing) {
  if (file.size > 3 * 1024 * 1024)
    throw Error("CSV должен быть не больше 3 МБ.");
  const source = await file.text();
  if (source.includes("\uFFFD"))
    throw Error("Сохраните таблицу в формате «CSV UTF-8».");
  const result = Papa.parse(source, {
    skipEmptyLines: "greedy",
    delimitersToGuess: [",", ";", "\t"],
  });
  const failure = result.errors.find(
    (error) => error.code !== "UndetectableDelimiter",
  );
  if (failure)
    throw Error(`Ошибка CSV около записи ${(failure.row ?? 0) + 1}.`);
  const [headers = [], ...rows] = result.data;
  const normalized = headers.map((header) => header.trim().toLowerCase());
  const positions = Object.fromEntries(
    Object.entries(columns).map(([key, aliases]) => [
      key,
      normalized.findIndex((name) => aliases.includes(name)),
    ]),
  );
  if (positions.name === -1) throw Error("В таблице нужна колонка «Название».");
  if (!rows.length) throw Error("В таблице нет деталей.");
  if (rows.length > 500)
    throw Error("За один раз можно добавить до 500 деталей.");

  const known = new Set(existing.map((part) => part.id.toUpperCase()));
  const parts = [];
  const errors = [];
  let skipped = 0;
  for (const [index, row] of rows.entries()) {
    const values = Object.fromEntries(
      Object.keys(columns).map((key) => [
        key,
        (row[positions[key]] ?? "").trim(),
      ]),
    );
    const id = values.id.toUpperCase();
    const priceText = values.price.replace(/[\s₽]/gu, "").replace(",", ".");
    const price = Number(priceText);
    const status = values.status || "В наличии";
    let error = "";
    if (row.length !== headers.length)
      error = "число полей отличается от заголовка";
    else if (!values.name || values.name.length > 180)
      error = "укажите название до 180 знаков";
    else if (id && !/^P-[A-Z0-9-]{1,60}$/.test(id))
      error =
        "артикул должен начинаться с P- и содержать латинские буквы, цифры или дефисы";
    else if (
      priceText &&
      (!/^\d+(\.\d{1,2})?$/.test(priceText) || price > 999999999)
    )
      error = "укажите корректную цену";
    else if (!["В наличии", "В резерве", "Продана"].includes(status))
      error = "неизвестный статус";
    if (error) {
      errors.push(`Запись ${index + 2}: ${error}.`);
      continue;
    }
    if (id && known.has(id)) {
      skipped += 1;
      continue;
    }
    const partId = id || generateId(known);
    known.add(partId);
    parts.push({
      ...values,
      id: partId,
      price,
      status,
      photos: [],
      sale: null,
      priceCheckedAt: null,
      donorId: "",
      source: "",
      note: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  if (errors.length) {
    const remaining =
      errors.length > 5 ? ` Ещё ошибок: ${errors.length - 5}.` : "";
    throw Error(errors.slice(0, 5).join(" ") + remaining);
  }
  return { parts, skipped };
}

function generateId(known) {
  let id;
  do {
    id = "P-" + crypto.randomUUID().slice(0, 8).toUpperCase();
  } while (known.has(id));
  return id;
}
