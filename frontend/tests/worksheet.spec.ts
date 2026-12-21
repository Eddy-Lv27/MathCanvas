import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { DraftDocument, XY } from "../src/types/ink";

const f = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });
const surface = (page: Page) => page.getByRole("region", { name: "手写画布" });
const draftKey = "mathcanvas:notebook:v1";

async function draft(page: Page): Promise<DraftDocument | null> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "null"), draftKey);
}

async function gesture(page: Page, points: readonly XY[], steps = 5) {
  const box = (await surface(page).boundingBox())!;
  await page.mouse.move(box.x + points[0].x, box.y + points[0].y);
  await page.mouse.down();
  for (const point of points.slice(1)) await page.mouse.move(box.x + point.x, box.y + point.y, { steps });
  await page.mouse.up();
}

test("writes marks, separates neighboring problems and preserves coordinates under zoom and pan", async ({ page }) => {
  const remote: string[] = [];
  page.on("request", request => {
    if (!request.url().startsWith("http://127.0.0.1:4173/")) remote.push(request.url());
  });
  await page.goto("/");
  await expect(page.locator(".document-status")).toContainText("0 笔");
  await gesture(page, [{ x: 92, y: 90 }, { x: 95, y: 124 }]);
  await gesture(page, [{ x: 110, y: 106 }, { x: 138, y: 106 }]);
  await gesture(page, [{ x: 124, y: 94 }, { x: 124, y: 118 }]);
  await gesture(page, [{ x: 340, y: 90 }]);
  await expect(page.locator(".document-status")).toContainText("4 笔");
  await expect(page.locator(".document-status")).toContainText("2 组");
  await f(page, "显示笔迹分组").click();
  await f(page, "放大").click();
  await expect(page.locator(".zoom-value")).toHaveText("125%");
  await f(page, "手形").click();
  await gesture(page, [{ x: 200, y: 200 }, { x: 271, y: 233 }]);
  await expect.poll(async () => (await draft(page))?.pages[0].viewport.scale).toBe(1.25);
  const view = (await draft(page))!.pages[0].viewport;
  const previous = (await draft(page))!.pages[0].strokes;
  await f(page, "钢笔").click();
  await f(page, "靛蓝").click();
  await page.getByLabel("笔宽").selectOption("4");
  await gesture(page, [{ x: 600, y: 250 }, { x: 630, y: 250 }]);
  await expect.poll(async () => (await draft(page))?.pages[0].strokes.length).toBe(5);
  const saved = (await draft(page))!.pages[0];
  expect(saved.strokes.slice(0, 4)).toEqual(previous);
  expect(saved.strokes[4].points[0].x).toBeCloseTo((599 - view.x) / 1.25, 0);
  expect(saved.strokes[4]).toMatchObject({ width: 4, color: "#2863a6" });
  expect(remote).toEqual([]);
});

test("moves a lasso selection and erases a crossed stroke in a single undoable gesture", async ({ page }) => {
  await page.goto("/");
  await gesture(page, [{ x: 100, y: 82 }, { x: 100, y: 137 }]);
  await gesture(page, [{ x: 125, y: 81 }, { x: 125, y: 137 }]);
  await gesture(page, [{ x: 350, y: 80 }, { x: 350, y: 135 }]);
  await f(page, "套索").click();
  await gesture(page, [{ x: 87, y: 68 }, { x: 138, y: 68 }, { x: 138, y: 153 }, { x: 87, y: 153 }, { x: 87, y: 68 }]);
  await expect(page.locator(".selection-status")).toHaveText("已选 2 笔");
  await gesture(page, [{ x: 110, y: 100 }, { x: 157, y: 120 }]);
  await expect.poll(async () => (await draft(page))?.pages[0].strokes[0].points[0].x).toBe(146);
  await f(page, "橡皮").click();
  await gesture(page, [{ x: 118, y: 120 }, { x: 195, y: 120 }], 1);
  await expect(page.locator(".document-status")).toContainText("1 笔");
  await f(page, "撤销").click();
  await expect(page.locator(".document-status")).toContainText("3 笔");
  await f(page, "重做").click();
  await expect(page.locator(".document-status")).toContainText("1 笔");
  await surface(page).focus();
  await page.keyboard.press("Control+z");
  await expect(page.locator(".document-status")).toContainText("3 笔");
});

test("saves multiple pages, reopens through reload and restores a versioned local file", async ({ page }) => {
  await page.goto("/");
  const title = page.getByRole("textbox", { name: "草稿名称" });
  await title.fill("分数练习");
  await title.press("Enter");
  await f(page, "点阵纸").click();
  await gesture(page, [{ x: 110, y: 90 }, { x: 147, y: 90 }]);
  await f(page, "草稿页").click();
  await f(page, "新建草稿页").click();
  await expect(title).toHaveValue("草稿 2");
  await expect(page.locator(".document-status")).toContainText("0 笔");
  await f(page, "方格纸").click();
  await gesture(page, [{ x: 140, y: 120 }, { x: 155, y: 146 }]);
  await f(page, "保存").click();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.reload();
  await expect(title).toHaveValue("草稿 2");
  await expect(f(page, "方格纸")).toHaveAttribute("aria-pressed", "true");
  await f(page, "草稿页").click();
  await f(page, "分数练习").click();
  await expect(f(page, "点阵纸")).toHaveAttribute("aria-pressed", "true");
  await page.locator('summary[aria-label="文件"]').click();
  const [download] = await Promise.all([page.waitForEvent("download"), f(page, "导出草稿").click()]);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const content = Buffer.concat(chunks);
  const exported = JSON.parse(content.toString()) as DraftDocument;
  expect(exported.pages.map(item => item.strokes.length)).toEqual([1, 1]);

  const field = page.locator('input[type="file"]');
  await field.setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(page.getByText("此草稿版本暂不受支持。")).toBeVisible();
  await expect(title).toHaveValue("分数练习");
  await page.evaluate(key => localStorage.removeItem(key), draftKey);
  await page.reload();
  await field.setInputFiles({ name: "draft.json", mimeType: "application/json", buffer: content });
  await expect(title).toHaveValue("分数练习");
  await expect.poll(() => draft(page)).toEqual(exported);
});

test("records pen pressure, and cancels a provisional stroke on pointer cancellation at high DPI", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 920, height: 660 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  const box = (await surface(page).boundingBox())!;
  const session = await context.newCDPSession(page);
  const x = box.x + 50;
  const y = box.y + 130;
  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen", force: 0.22,
  });
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseMoved", x: x + 35, y, buttons: 1, pointerType: "pen", force: 0.81,
  });
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: x + 35, y, button: "left", buttons: 0, clickCount: 1, pointerType: "pen", force: 0,
  });
  await expect.poll(async () => (await draft(page))?.pages[0].strokes.length).toBe(1);
  const points = (await draft(page))!.pages[0].strokes[0].points;
  expect(points[0].pressure).toBeCloseTo(0.22, 2);
  expect(points.at(-1)?.pressure).toBeCloseTo(0.81, 2);
  await page.mouse.move(x + 160, y);
  await page.mouse.down();
  await page.mouse.move(x + 190, y + 5);
  await surface(page).dispatchEvent("pointercancel", { pointerId: 1, pointerType: "mouse", isPrimary: true });
  await page.mouse.up();
  await expect(page.locator(".document-status")).toContainText("1 笔");
  await expect(surface(page).locator("canvas").first()).toHaveJSProperty("width",
    Math.round((await surface(page).evaluate(element => element.clientWidth)) * 2));
  await context.close();
});

test("keeps the viewport and local tools usable on a narrow touch layout", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 720 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:4173/");
  const box = (await surface(page).boundingBox())!;
  expect(box.width).toBeGreaterThan(330);
  const groupButton = (await f(page, "显示笔迹分组").boundingBox())!;
  expect(groupButton.x + groupButton.width).toBeLessThan(390);
  for (const label of ["输入函数绘图", "重置视图"]) {
    const control = (await f(page, label).boundingBox())!;
    expect(control.x + control.width).toBeLessThanOrEqual(390);
  }
  await page.touchscreen.tap(box.x + 33, box.y + 60);
  await expect(page.locator(".document-status")).toContainText("1 笔");
  await f(page, "草稿页").click();
  await f(page, "新建草稿页").click();
  await f(page, "草稿页").click();
  await expect(page.locator(".document-status")).toContainText("0 笔");
  await context.close();
});
