import { test, expect } from "@playwright/test";
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHioAAAAASUVORK5CYII=",
  "base64",
);
test("карточка, фото, поиск, QR, резервная копия и восстановление", async ({
  page,
}, info) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Начните с первой детали" }),
  ).toBeVisible();
  await page.locator("#add").click();
  await page.getByLabel("Название *", { exact: true }).fill("Фара левая");
  await page.getByLabel("Цена, ₽").fill("4500");
  await page.getByLabel("OEM-номер", { exact: true }).fill("ABC123");
  await page.getByLabel("Кросс-номера", { exact: true }).fill("CROSS777");
  await page.getByLabel("Место хранения").fill("А-12");
  await page.getByLabel("Состояние и дефекты").fill("Царапина на корпусе");
  await page.locator("#photos-input").setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: await page.screenshot({
      clip: { x: 0, y: 0, width: 100, height: 100 },
    }),
  });
  await expect(page.locator("#photos-preview img")).toHaveCount(1);
  await page.locator("#generate").click();
  await expect(page.locator("[name=description]")).toHaveValue(/Царапина/);
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(page.locator(".card")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".card img")).toBeVisible();
  await page.locator("#search").fill("CROSS777");
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator("#search").fill("нет совпадения");
  await expect(page.locator(".card")).toHaveCount(0);
  await page.locator("#search").fill("");
  await page.locator(".card").click();
  await expect(page.locator("#hero-photo")).toBeVisible();
  await page.evaluate(() => {
    window.print = () => {
      window.printed = true;
    };
  });
  await page.locator("#label").click();
  await page.locator("#print-label").click();
  await expect.poll(() => page.evaluate(() => window.printed)).toBe(true);
  await expect(page.locator("#print-area img")).toHaveAttribute(
    "src",
    /^data:image\/png/,
  );
  const dl = page.waitForEvent("download");
  await page.locator("#backup").click();
  const download = await dl;
  const path = info.outputPath("backup.zip");
  await download.saveAs(path);
  await page.locator(".card").click();
  page.once("dialog", (d) => d.accept());
  await page.locator("#delete").click();
  await expect(page.locator(".card")).toHaveCount(0);
  page.once("dialog", (d) => d.accept());
  await page.locator("#restore-file").setInputFiles(path);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".card img")).toBeVisible();
  await page.locator(".card").click();
  await page.locator("#sell").click();
  await page.getByRole("button", { name: "Подтвердить продажу" }).click();
  await page.locator("#close-detail").click();
  await page.locator("#status").selectOption("В наличии");
  await expect(page.locator(".card")).toHaveCount(0);
  await page.locator("#status").selectOption("");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: info.outputPath("mobile.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
test("данные выводятся как текст, испорченный архив не меняет базу", async ({
  page,
}, info) => {
  await page.goto("/");
  await page.locator("#add").click();
  await page
    .getByLabel("Название *", { exact: true })
    .fill("<img src=x onerror=alert(1)>");
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(page.locator(".card h3")).toHaveText(
    "<img src=x onerror=alert(1)>",
  );
  await expect(page.locator(".card h3 img")).toHaveCount(0);
  await page.locator("#restore-file").setInputFiles({
    name: "bad.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("invalid"),
  });
  await expect(page.locator(".toast")).toContainText("Не удалось");
  await expect(page.locator(".card")).toHaveCount(1);
  await page.screenshot({
    path: info.outputPath("desktop.png"),
    fullPage: true,
  });
});
test("донор, проверка цены, продажа, доходность, этикетки и полный архив", async ({
  page,
}, info) => {
  await page.goto("/");
  await page.locator("#donors").click();
  await page
    .getByLabel("Название донора *", { exact: true })
    .fill("BMW E46 #1");
  await page.getByLabel("Стоимость покупки, ₽").fill("10000");
  await page.getByLabel("Дополнительные затраты, ₽").fill("2000");
  await page
    .getByRole("button", { name: "Добавить донора", exact: true })
    .click();
  await expect(page.locator(".donor-report")).toHaveCount(1);
  await page.locator("#close-business").click();
  await page.locator("#add").click();
  await page.getByLabel("Название *", { exact: true }).fill("Двигатель");
  await page.getByLabel("Цена, ₽").fill("16000");
  await page.getByLabel("Донор из учёта").selectOption({ label: "BMW E46 #1" });
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await page.locator(".card").click();
  await page.locator("#check-price").click();
  await expect(page.locator("#check-price")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.locator("#edit").click();
  await page.getByLabel("Цена, ₽").fill("15000");
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(page.locator(".price-state")).toHaveText("Цена не проверена");
  await page.locator(".card").click();
  await page.locator("#check-price").click();
  await page.locator("#sell").click();
  await page.getByLabel("Фактическая цена продажи, ₽").fill("14000");
  await page.getByLabel("Канал продажи").selectOption("Дром");
  await page.getByRole("button", { name: "Подтвердить продажу" }).click();
  await expect(page.locator("#detail")).toContainText("Дром");
  await page.evaluate(() => (window.print = () => {}));
  await page.locator("#label").click();
  await page.locator("#label-size").selectOption("58");
  await page.locator("#label-copies").fill("2");
  await page.locator("#print-label").click();
  await expect(page.locator("#print-area .stock-label")).toHaveCount(2);
  await page.pdf({
    path: info.outputPath("labels.pdf"),
    preferCSSPageSize: true,
  });
  await page.locator("#donors").click();
  const report = page.locator(".donor-report");
  await expect(report).toContainText("16.7%");
  await expect(report).toContainText("1 из 1");
  await page.locator("[data-donor-parts]").click();
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator("#search").fill("none");
  await page.locator("#all-parts").click();
  await expect(page.locator(".card")).toHaveCount(1);
  const downloadEvent = page.waitForEvent("download");
  await page.locator("#backup").click();
  const download = await downloadEvent,
    path = info.outputPath("full.zip");
  await download.saveAs(path);
  await page.locator(".card").click();
  page.once("dialog", (d) => d.accept());
  await page.locator("#undo-sale").click();
  await page.locator("#close-detail").click();
  await page.locator("#donors").click();
  await expect(report).toContainText("-100.0%");
  await page.locator("#close-business").click();
  page.once("dialog", (d) => d.accept());
  await page.locator("#restore-file").setInputFiles(path);
  await expect(page.locator(".toast")).toContainText("восстановлены");
  await page.reload();
  await page.locator("#donors").click();
  await expect(report).toContainText("16.7%");
  await page.locator("#close-business").click();
  await page.locator(".card").click();
  await expect(page.locator("#check-price")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("#detail")).toContainText("Дром");
});

test("CSV imports valid parts, skips duplicate stock codes and leaves invalid batches untouched", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#import-csv").click();
  const file = page.getByLabel("Файл Excel или CSV");
  const csv = (text) => ({
    name: "parts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(text),
  });
  await file.setInputFiles(
    csv("Артикул;Название;Цена;Место\nP-CSV123;Чужая строка;пять;A2"),
  );
  await expect(page.locator("#csv-import [role=status]")).toContainText(
    "укажите корректную цену",
  );
  await expect(page.locator("#confirm-import")).toBeDisabled();
  const source =
    '\uFEFFАртикул;Название;Цена;Место\r\nP-CSV123;"Фара; левая";"123,50";Б-2';
  await file.setInputFiles(csv(source));
  await expect(page.locator("#csv-preview")).toContainText("Фара; левая");
  await page.locator("#confirm-import").click();
  await expect(page.locator(".card")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".card")).toContainText("Фара; левая");
  await page.locator("#import-csv").click();
  await file.setInputFiles(csv(source));
  await expect(page.locator("#csv-import [role=status]")).toContainText(
    "Совпадающих артикулов: 1",
  );
  await expect(page.locator("#confirm-import")).toBeDisabled();
});

test("QR file and camera open the exact card and stop the camera", async ({
  page,
}) => {
  const { default: QRCode } = await import("qrcode");
  await page.goto("/");
  await page.locator("#add").click();
  await page.getByLabel("Название *", { exact: true }).fill("Фонарь для QR");
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(page.locator(".card")).toHaveCount(1);
  const id = await page.locator(".card").getAttribute("data-id");
  const buffer = await QRCode.toBuffer(id, { width: 320 });
  await page.locator("#scan-qr").click();
  await page
    .locator("#scanner input")
    .setInputFiles({ name: "label.png", mimeType: "image/png", buffer });
  await expect(page.locator("#detail")).toContainText("Фонарь для QR");
  await page.locator("#close-detail").click();
  await page.evaluate(async (png) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext("2d");
      const fake = canvas.captureStream(12);
      const timer = setInterval(() => {
        ctx.drawImage(image, 0, 0);
        if (fake.getTracks()[0].readyState === "ended") clearInterval(timer);
      }, 80);
      window.testQrTrack = fake.getTracks()[0];
      return fake;
    };
  }, buffer.toString("base64"));
  await page.locator("#scan-qr").click();
  await page.locator("#camera-start").click();
  await expect(page.locator("#detail")).toContainText("Фонарь для QR");
  await expect
    .poll(() => page.evaluate(() => window.testQrTrack?.readyState))
    .toBe("ended");
});

test("A4 includes the main photo, QR and card data after printing labels", async ({
  page,
}, info) => {
  await page.goto("/");
  await page.locator("#add").click();
  await page.getByLabel("Название *", { exact: true }).fill("Зеркало");
  await page
    .getByLabel("Применимость", { exact: true })
    .fill("Toyota Corolla E150");
  await page
    .getByLabel("Описание для покупателя")
    .fill("Левое зеркало с подогревом");
  await page.getByLabel("Внутренняя заметка").fill("Закрытая заметка");
  await page.locator("#photos-input").setInputFiles({
    name: "photo.png",
    mimeType: "image/png",
    buffer: await page.screenshot({
      clip: { x: 0, y: 0, width: 100, height: 100 },
    }),
  });
  await expect(page.locator("#photos-preview img")).toHaveCount(1);
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await page.locator(".card").click();
  await page.evaluate(() => (window.print = () => {}));
  await page.locator("#label").click();
  await page.locator("#print-label").click();
  await page.locator(".card").click();
  await page.locator("#print-card").click();
  const printArea = page.locator("#print-area.part-paper");
  await expect(printArea).toContainText("Toyota Corolla E150");
  await expect(printArea).toContainText("Левое зеркало с подогревом");
  await expect(printArea).not.toContainText("Закрытая заметка");
  await expect(printArea.locator("img")).toHaveCount(2);
  expect(await page.locator("#label-print-style").textContent()).toContain(
    "size: A4",
  );
  await page.pdf({
    path: info.outputPath("part-card.pdf"),
    preferCSSPageSize: true,
  });
});

test("Excel imports the first worksheet directly", async ({ page }) => {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const office = "http://schemas.openxmlformats.org";
  const sheet = office + "/spreadsheetml/2006/main";
  const relationship = office + "/officeDocument/2006/relationships";
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="${office}/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  </Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="${office}/package/2006/relationships">
    <Relationship Id="rId1" Type="${relationship}/officeDocument" Target="xl/workbook.xml"/>
  </Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="${sheet}" xmlns:r="${relationship}">
    <sheets><sheet name="Склад" sheetId="1" r:id="rId1"/></sheets>
  </workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${office}/package/2006/relationships">
    <Relationship Id="rId1" Type="${relationship}/worksheet" Target="worksheets/sheet1.xml"/>
  </Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="${sheet}"><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Название</t></is></c><c r="B1" t="inlineStr"><is><t>Цена</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Крыло заднее</t></is></c><c r="B2"><v>3500</v></c></row>
  </sheetData></worksheet>`,
  );
  await page.goto("/");
  await page.locator("#import-csv").click();
  await page.getByLabel("Файл Excel или CSV").setInputFiles({
    name: "catalog.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
  });
  await expect(page.locator("#csv-preview")).toContainText("Крыло заднее");
  await page.locator("#confirm-import").click();
  await expect(page.locator(".card")).toContainText("Крыло заднее");
});

test("keyboard reaches the catalog and resets a search without losing focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "К основному содержанию" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#warehouse-main")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#add")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Новая запчасть" }),
  ).toBeVisible();
  const name = page.getByLabel("Название *", { exact: true });
  await expect(name).toBeFocused();
  await name.fill("Фара для проверки");
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
  await expect(page.locator(".card")).toHaveCount(1);
  await page.getByLabel("Поиск запчастей").fill("другой номер");
  await page.getByRole("button", { name: "Сбросить фильтры" }).press("Enter");
  await expect(page.getByLabel("Поиск запчастей")).toBeFocused();
  await expect(page.locator(".card")).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
});

test("the editor saves a new item before opening its QR label", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#add").click();
  await page
    .getByLabel("Название *", { exact: true })
    .fill("Запчасть для этикетки");
  await page.getByLabel("OEM-номер", { exact: true }).fill("AB121");
  await page
    .getByRole("button", { name: "Сохранить и печатать этикетку" })
    .click();
  await expect(page.locator("#label-dialog")).toBeVisible();
  await expect(page.locator("#label-preview")).toContainText("AB121");
  const code = await page.locator(".card").getAttribute("data-id");
  await expect(page.locator("#label-preview")).toContainText(code);
  await page.reload();
  await expect(page.locator(".card")).toHaveAttribute("data-id", code);
});

test("категории видны в каталоге и сохраняются в карточке", async ({
  page,
}) => {
  await page.goto("/");
  const filter = page.locator("#part-category-filter");
  await expect(
    filter.getByRole("option", { name: "Оптика", exact: true }),
  ).toHaveCount(1);

  const addPart = async (name, category) => {
    await page.locator("#add").click();
    await page.getByLabel("Название *", { exact: true }).fill(name);
    if (category)
      await page.locator('[name="category"]').selectOption(category);
    await page
      .getByRole("button", { name: "Сохранить деталь", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Открыть " + name }),
    ).toBeVisible();
  };
  await addPart("Фара", "Оптика");
  await addPart("Крепёж");
  await page.reload();
  await filter.selectOption({ label: "Оптика" });
  await expect(page.locator(".card")).toHaveCount(1);
  await page.getByRole("button", { name: "Открыть Фара", exact: true }).click();
  await expect(
    page.locator("#detail").getByText("Оптика", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Закрыть", exact: true }).click();
  await filter.selectOption({ label: "Без категории" });
  await expect(page.locator(".card h3")).toHaveText("Крепёж");
  await page.getByRole("button", { name: "Все запчасти", exact: true }).click();
  await expect(page.locator(".card")).toHaveCount(2);
});

test("ошибка фотографии видна в открытой форме карточки", async ({ page }) => {
  await page.goto("/");
  await page.locator("#add").click();
  await page.getByLabel("Название *", { exact: true }).fill("Карточка с фото");
  await page.locator("#photos-input").setInputFiles({
    name: "damaged.png",
    mimeType: "image/png",
    buffer: Buffer.from("damaged"),
  });
  await expect(page.locator("#editor [role=alert]")).toContainText(
    "Не удалось открыть фотографии",
  );
  const save = page.getByRole("button", {
    name: "Сохранить деталь",
    exact: true,
  });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator(".card h3")).toHaveText("Карточка с фото");
});
