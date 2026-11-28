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
  await page
    .locator("#photos-input")
    .setInputFiles({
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
  await page.locator("#edit").click();
  await page.locator("[name=status]").selectOption("Продана");
  await page.getByRole("button", { name: "Сохранить деталь" }).click();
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
  await page
    .locator("#restore-file")
    .setInputFiles({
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
