import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { colon, equals, jie, one, slash, tu, two, warpedCommand, x, y } from "./commandInk";
import type { Shape } from "./commandInk";

const graphCard = (page: Page) => page.getByTestId("function-graph");
const paper = (page: Page) => page.getByRole("region", { name: "手写画布" });
const commandReplies = (page: Page) => page.waitForResponse(response => response.url().endsWith("/api/v1/tasks") &&
  response.request().postDataJSON()?.action === "command");

async function draw(page: Page, shape: Shape, x0: number, y0: number, scale = 1) {
  const origin = (await paper(page).boundingBox())!;
  for (const [[x, y], ...rest] of shape) {
    await page.mouse.move(origin.x + x0 + x * scale, origin.y + y0 + y * scale);
    await page.mouse.down();
    for (const [x, y] of rest) await page.mouse.move(origin.x + x0 + x * scale, origin.y + y0 + y * scale);
    await page.mouse.up();
  }
}

test("typed functions draw with real domains and separate SVG branches", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  await page.getByRole("button", { name: "输入函数绘图" }).click();
  const panel = page.getByRole("region", { name: "绘图", exact: true });
  for (const [source, equations, branches] of [
    ["y=2x+1", "y = 2*x + 1", 1],
    ["f(x)=x^2", "f(x) = x**2", 1],
    ["y=1/x", "y = 1/x", 2],
    ["y=sqrt(x)", "y = sqrt(x)", 1],
    ["y=(x^2-1)/(x-1)", "y = (x**2 - 1)/(x - 1)", 2],
  ] as const) {
    await panel.getByRole("textbox", { name: "函数算式" }).fill(source);
    await panel.getByRole("button", { name: "绘制图像", exact: true }).click();
    await expect(graphCard(page)).toHaveAttribute("aria-label", "函数图像 " + equations);
    await expect(graphCard(page)).toHaveAttribute("data-domain-pieces", String(branches));
    await expect(graphCard(page).locator('path[stroke="#246758"]')).toHaveCount(branches);
  }
  expect(errors).toEqual([]);
  await expect(page.locator(".document-status")).toContainText("0 笔");
});

test("plots trigonometric and logarithmic functions without joining across excluded points", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "输入函数绘图" }).click();
  const panel = page.getByRole("region", { name: "绘图", exact: true });
  const input = panel.getByRole("textbox", { name: "函数算式" });
  const path = graphCard(page).locator('path[stroke="#246758"]');
  for (const [source, rendered, split] of [
    ["f(x)=sin(x)", "f(x) = sin(x)", false],
    ["g(x)=tan(x)", "g(x) = tan(x)", true],
    ["y=ln(x^2-1)", "y = ln(x**2 - 1)", true],
  ] as const) {
    await input.fill(source);
    await panel.getByRole("button", { name: "绘制图像", exact: true }).click();
    await expect(graphCard(page)).toHaveAttribute("aria-label", "函数图像 " + rendered);
    await expect(path).toHaveAttribute("d", split ? /M[^M]+M/ : /M[^M]+L/);
  }
  await expect(graphCard(page)).toHaveAttribute("data-domain-pieces", "2");
  await expect(panel.locator(".graph-domain")).toContainText("定义域");
  const original = await path.getAttribute("d");
  await graphCard(page).locator(".function-graph-board").hover();
  await page.mouse.wheel(0, -280);
  await expect(path).not.toHaveAttribute("d", original!);
});

test("real OCR binds suffix 解： and prefix 图：; graph interaction does not alter ink", async ({ page }) => {
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1", "Requires local UniMERNet GPU and PP-OCRv5");
  const health = await (await page.request.get("/api/v1/health")).json();
  expect(health.commands).toMatchObject({ name: "PP-OCRv5_mobile_rec", state: "ready", device: "cpu" });
  expect(health.models[0]).toMatchObject({ name: "UniMERNet", state: "ready", device: "gpu:0" });
  await page.goto("/");
  await draw(page, x, 95, 105);
  await draw(page, equals, 130, 105);
  await draw(page, two, 165, 105);
  const solve = commandReplies(page);
  await draw(page, jie, 228, 98);
  await draw(page, colon, 281, 110);
  const solveResponse = await solve;
  const solved = await solveResponse.json();
  expect(solved, JSON.stringify(solved)).toMatchObject({ command: { action: "solve", device: "cpu" },
    recognized: { latex: "x=2", device: "gpu:0" }, result: { kind: "solution", values: [["2"]] } });
  expect(solved.command.text).toMatch(/^解[：:]?$/);
  expect(solveResponse.request().postDataJSON().strokes).toHaveLength(5);
  expect(solveResponse.request().postDataJSON().commandStrokes).toHaveLength(jie.length + colon.length);
  const solutionCard = page.getByTestId("command-result");
  await expect(solutionCard).toHaveAttribute("data-state", "completed");
  await expect(solutionCard.locator("math mn")).toHaveText("2");
  await expect(solutionCard).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const canvas = (await paper(page).boundingBox())!;
  const solution = (await solutionCard.boundingBox())!;
  expect(solution.x - canvas.x).toBeGreaterThan(284);
  expect(solution.y - canvas.y).toBeGreaterThan(142);

  await draw(page, tu, 82, 275);
  await draw(page, colon, 127, 286);
  const plot = commandReplies(page);
  await draw(page, y, 210, 281);
  await draw(page, equals, 238, 281);
  await draw(page, one, 269, 280);
  await draw(page, slash, 285, 281);
  await draw(page, x, 305, 281);
  const plotResponse = await plot;
  const plotted = await plotResponse.json();
  expect(plotted, JSON.stringify(plotted)).toMatchObject({ command: { action: "plot" },
    recognized: { latex: "y=1/x", device: "gpu:0" }, result: { kind: "graph", text: "y = 1/x" } });
  expect(plotted.command.text).toMatch(/^图[：:]?$/);
  expect(plotResponse.request().postDataJSON().commandStrokes).toHaveLength(tu.length + colon.length);
  await expect(graphCard(page)).toHaveAttribute("data-domain-pieces", "2");
  await expect(graphCard(page).locator('path[stroke="#246758"]')).toHaveCount(2);
  const bounds = (await graphCard(page).boundingBox())!;
  expect(bounds.x - canvas.x).toBeGreaterThan(130);
  expect(bounds.x - canvas.x).toBeLessThan(170);
  expect(bounds.y - canvas.y).toBeGreaterThan(318);
  const toolbar = (await graphCard(page).locator(".function-graph-toolbar").boundingBox())!;
  await page.mouse.move(toolbar.x + 45, toolbar.y + 12);
  await page.mouse.down();
  await page.mouse.move(toolbar.x + 82, toolbar.y + 31, { steps: 3 });
  await page.mouse.up();
  expect((await graphCard(page).boundingBox())!.x).toBeGreaterThan(bounds.x + 25);
  await graphCard(page).locator(".function-graph-board").hover();
  const branch = graphCard(page).locator('path[stroke="#246758"]').first();
  const beforeZoom = await branch.getAttribute("d");
  await page.mouse.wheel(0, -220);
  await expect(branch).not.toHaveAttribute("d", beforeZoom!);
  await expect(page.getByLabel("缩放比例")).toHaveText("100%");
  await expect(page.locator(".document-status")).toContainText("38 笔");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(graphCard(page)).toHaveCount(0);
  await expect(page.getByTestId("command-result").filter({ hasText: "2" })).toHaveCount(1);

  const output = process.env.MATHCANVAS_PHASE5_OUT;
  if (output) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({ health, solve: solved, plot: plotted }, null, 2) + "\n");
  }
});

test("real OCR accepts compressed and slanted handwritten commands with a colon", async ({ page }) => {
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1", "Requires local UniMERNet GPU and PP-OCRv5");
  await page.goto("/");
  await draw(page, x, 95, 105);
  await draw(page, equals, 130, 105);
  await draw(page, two, 165, 105);
  const solved = commandReplies(page);
  await draw(page, warpedCommand(jie, -.25, .7, true), 237, 98);
  expect(await (await solved).json()).toMatchObject({ command: { action: "solve" }, result: { values: [["2"]] } });
  await draw(page, y, 95, 290);
  await draw(page, equals, 130, 290);
  await draw(page, one, 165, 290);
  await draw(page, slash, 181, 290);
  await draw(page, x, 201, 290);
  const plotted = commandReplies(page);
  await draw(page, warpedCommand(tu, -.25, .7, true), 278, 284);
  expect(await (await plotted).json()).toMatchObject({ command: { action: "plot" }, result: { text: "y = 1/x" } });
  await expect(graphCard(page)).toBeVisible();
});

test("real command OCR asks for a lasso when neighboring formulas are equally close", async ({ page }) => {
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1", "Requires the local OCR service");
  await page.goto("/");
  for (const left of [95, 314]) {
    await draw(page, x, left, 105);
    await draw(page, equals, left + 35, 105);
    await draw(page, two, left + 70, 105);
  }
  const pending = commandReplies(page);
  await draw(page, jie, 228, 98);
  const response = await pending;
  expect(response.request().postDataJSON().strokes).toEqual([]);
  expect(await response.json()).toMatchObject({ status: "failed", command: { text: "解" }, error: { code: "AMBIGUOUS" } });
  await page.getByTestId("command-result").hover();
  await page.getByTestId("command-result").getByRole("button", { name: "手写指令详情" }).click();
  await expect(page.getByRole("region", { name: "手写指令详情" })).toContainText("请套索选中算式");
});
