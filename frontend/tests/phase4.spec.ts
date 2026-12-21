import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const panel = (page: Page) => page.getByRole("region", { name: "求解", exact: true });
const canvas = (page: Page) => page.getByRole("region", { name: "手写画布" });
type Point = [number, number];
type Shape = readonly Point[][];

const x: Shape = [[[0, 11], [5, 8], [8, 9], [10, 15], [13, 20], [17, 20]],
  [[15, 7], [12, 11], [9, 16], [6, 20], [1, 21]]];
const y: Shape = [[[0, 2], [6, 10], [12, 20]], [[21, 1], [15, 13], [9, 26], [5, 31]]];
const plus: Shape = [[[0, 15], [20, 15]], [[10, 5], [10, 25]]];
const minus: Shape = [[[0, 15], [20, 15]]];
const equals: Shape = [[[0, 10], [23, 10]], [[0, 21], [23, 21]]];
const less: Shape = [[[20, 4], [0, 15], [20, 26]]];
const one: Shape = [[[1, 10], [10, 1], [10, 30]]];
const two: Shape = [[[1, 7], [4, 2], [11, 0], [17, 3], [20, 7], [19, 12],
  [13, 17], [5, 25], [1, 29], [21, 29]]];
const five: Shape = [[[20, 1], [5, 1], [2, 14], [9, 12], [16, 14], [20, 18],
  [19, 24], [15, 28], [8, 30], [2, 27]]];
const brace: Shape = [[[21, 0], [15, 1], [11, 8], [10, 22], [10, 38], [7, 49], [0, 54],
  [7, 60], [10, 68], [10, 84], [11, 100], [15, 106], [21, 108]]];

async function draw(page: Page, shape: Shape, x: number, y: number) {
  const box = (await canvas(page).boundingBox())!;
  for (const [[a, b], ...points] of shape) {
    await page.mouse.move(box.x + x + a, box.y + y + b);
    await page.mouse.down();
    for (const [a, b] of points) await page.mouse.move(box.x + x + a, box.y + y + b);
    await page.mouse.up();
  }
}

async function select(page: Page, box: [number, number, number, number]) {
  const [x, y, right, bottom] = box;
  await page.getByRole("button", { name: "套索", exact: true }).click();
  await draw(page, [[[x, y], [right, y], [right, bottom], [x, bottom], [x, y]]], 0, 0);
}

test("the local solve form displays exact solutions, empty sets and original domain conditions", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "输入求解" }).click();
  const input = panel(page).getByRole("textbox", { name: "求解算式" });
  const submit = panel(page).getByRole("button", { name: "求解算式", exact: true });
  for (const [source, outcome] of [
    ["x²-5x+6=0", "multiple"], ["x²+1=0", "none"], ["x=x", "all_real"],
    ["x+y=5\nx-y=1", "unique"], ["x^2-4<=0", "interval"],
    ["(x^2-1)/(x-1)=2", "none"], ["sqrt(x+2)=x", "unique"],
  ]) {
    await input.fill(source);
    await submit.click();
    const answer = panel(page).getByTestId("calculation-answer");
    await expect(answer).toHaveAttribute("data-outcome", outcome);
    if (source.includes("/")) {
      await expect(answer).toHaveText("无实数解");
      await expect(panel(page).getByRole("list", { name: "定义域条件" })).toBeVisible();
    }
  }
  await expect(page.locator(".document-status")).toContainText("0 笔");
});

test("RTX 4070 recognizes and solves single relations and a brace-delimited two-row selection", async ({ page }, info) => {
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1", "Requires the actual local UniMERNet GPU service");
  test.setTimeout(45_000);
  const health = await (await page.request.get("/api/v1/health")).json();
  expect(health.models[0]).toMatchObject({ name: "UniMERNet", state: "ready", device: "gpu:0" });
  const scenarios = [
    { id: "equation", figures: [[x, 95, 100], [equals, 130, 100], [two, 165, 100]] as const,
      selection: [70, 75, 220, 150] as const, expected: [["2"]], count: 5, outcome: "unique" },
    { id: "inequality", figures: [[x, 95, 100], [less, 130, 100], [two, 165, 100]] as const,
      selection: [70, 75, 220, 150] as const, expected: [], count: 4, outcome: "interval" },
    { id: "system", figures: [
      [brace, 70, 97], [x, 108, 100], [plus, 141, 100], [y, 174, 100], [equals, 210, 100], [five, 245, 100],
      [x, 108, 172], [minus, 141, 172], [y, 174, 172], [equals, 210, 172], [one, 245, 172],
    ] as const, selection: [55, 80, 285, 230] as const, expected: [["3", "2"]], count: 18, outcome: "unique" },
  ];
  const rows = [];
  for (const item of scenarios) {
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    for (const [shape, x, y] of item.figures) await draw(page, shape, x, y);
    await select(page, [...item.selection]);
    const response = page.waitForResponse("**/api/v1/tasks");
    const start = performance.now();
    await page.getByRole("button", { name: "求解选区" }).click();
    const reply = await response;
    const data = await reply.json();
    const task = reply.request().postDataJSON();
    await info.attach(item.id, { body: JSON.stringify({ data, rows: task.rows, strokes: task.strokes.length }),
      contentType: "application/json" });
    expect(task.action).toBe("solve");
    if (item.id === "system") {
      expect(task.rows.map((ids: string[]) => ids.length)).toEqual([9, 8]);
      expect(task.strokes).toHaveLength(item.count - 1);
    } else {
      expect(task.rows).toBeUndefined();
    }
    expect(data, JSON.stringify(data)).toMatchObject({ status: "completed",
      recognized: { device: "gpu:0" }, result: { kind: "solution", outcome: item.outcome, values: item.expected } });
    if (item.id === "inequality") expect(data.result.latex).toBe(String.raw`x \in \left(-\infty, 2\right)`);
    await expect(panel(page).getByTestId("calculation-answer")).toHaveAttribute("data-outcome", item.outcome);
    rows.push({ id: item.id, ...data, clickToVisibleMs: Math.round(performance.now() - start), count: item.count });
    await expect(page.locator(".document-status")).toContainText(item.count + " 笔");
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
  }
  const output = process.env.MATHCANVAS_PHASE4_OUT;
  if (output) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({ health, rows }, null, 2) + "\n");
  }
});

test("a real out-of-scope MathWriting equation can be corrected and solved without changing ink", async ({ page }) => {
  const replay = process.env.MATHCANVAS_REAL_INK;
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1" || !replay, "Requires the GPU and MathWriting stroke replay");
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles(replay!);
  await expect(page.locator(".document-status")).toContainText("32 笔");
  await select(page, [70, 262, 417, 405]);
  const recognized = page.waitForResponse("**/api/v1/tasks");
  await page.getByRole("button", { name: "求解选区" }).click();
  expect(await (await recognized).json()).toMatchObject({
    status: "failed", recognized: { device: "gpu:0" }, error: { code: "UNSUPPORTED" },
  });
  await expect(panel(page).getByText("识别原式")).toBeVisible();
  await panel(page).getByRole("textbox", { name: "求解算式" }).fill("sqrt(x+2)=x");
  const corrected = page.waitForResponse("**/api/v1/solve-text");
  await panel(page).getByRole("button", { name: "按更正求解" }).click();
  expect(await (await corrected).json()).toMatchObject({
    status: "completed", result: { values: [["2"]], conditions: [String.raw`x + 2 \geq 0`] },
  });
  await expect(panel(page).getByTestId("calculation-answer")).toHaveAttribute("data-outcome", "unique");
  await expect(page.locator(".document-status")).toContainText("32 笔");
});
