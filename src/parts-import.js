import Papa from "papaparse";

const columns = {
  id: ["артикул", "id"],
  name: ["название", "наименование", "name"],
  price: ["цена", "цена, ₽", "price"],
  status: ["статус", "status"],
  category: ["категория", "category"],
  oem: ["oem", "oem-номер"],
  cross: ["кросс-номера", "cross"],
  fitment: ["применимость", "fitment"],
  donor: ["донор", "donor"],
  location: ["место", "полка", "место хранения", "location"],
  condition: ["состояние", "condition"],
  description: ["описание", "description"],
};

export async function readPartsTable(file, existing) {
  if (file.size > 3 * 1024 * 1024)
    throw Error("Таблица должна быть не больше 3 МБ.");
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    let rows;
    try {
      rows = await readSheet(file);
    } catch {
      throw Error(
        "Не удалось открыть Excel. Проверьте, что это обычный файл .xlsx.",
      );
    }
    return parseRows(
      rows.filter((row) => row.some((cell) => String(cell ?? "").trim())),
      existing,
      false,
    );
  }
  return parseRows(await readCsv(file), existing, true);
}

async function readCsv(file) {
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
  return result.data;
}

function parseRows([headers = [], ...rows], existing, strictWidth) {
  const normalized = headers.map((header) =>
    String(header ?? "")
      .trim()
      .toLowerCase(),
  );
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
        String(row[positions[key]] ?? "").trim(),
      ]),
    );
    const id = values.id.toUpperCase();
    const priceText = values.price.replace(/[\s₽]/gu, "").replace(",", ".");
    const price = Number(priceText);
    const status = values.status || "В наличии";
    let error = "";
    if (strictWidth && row.length !== headers.length)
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
