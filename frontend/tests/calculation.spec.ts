import { expect, test } from "@playwright/test";

test("calculates a selected real handwritten formula on GPU and invalidates it on page changes", async ({ page }) => {
  const realInk = process.env.MATHCANVAS_REAL_INK;
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1" || !realInk, "Requires the verified local GPU backend and MathWriting replay");
  const health = await (await page.request.get("/api/v1/health")).json();
  expect(health.models[0]).toMatchObject({ name: "UniMERNet", device: "gpu:0", state: "ready" });

  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles(realInk!);
  await expect(page.locator(".document-status")).toContainText("32 笔");
  await page.getByRole("button", { name: "套索", exact: true }).click();
  const box = (await page.getByRole("region", { name: "手写画布" }).boundingBox())!;
  const start = { x: box.x + 70, y: box.y + 80 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const [x, y] of [[310, 80], [310, 210], [70, 210], [70, 80]]) {
    await page.mouse.move(box.x + x, box.y + y, { steps: 5 });
  }
  await page.mouse.up();
  await expect(page.locator(".selection-status")).toHaveText("已选 12 笔");
  const [live] = await Promise.all([
    page.waitForResponse(reply => reply.url().endsWith("/api/v1/tasks")),
    page.getByRole("button", { name: "计算选区", exact: true }).click(),
  ]);
  expect((await live.json()).recognized).toMatchObject({ device: "gpu:0", latex: String.raw`1+x+\frac{x^{2}}{2}` });
  await expect(page.getByTestId("calculation-answer").locator("span[aria-label]"))
    .toHaveAttribute("aria-label", "x**2/2 + x + 1");
  await expect(page.locator(".document-status")).toContainText("32 笔");

  // Delay delivery of a genuine response to check that switching pages invalidates an in-flight result.
  let unblock!: () => void;
  let notifyFetched!: (status: number) => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const fetched = new Promise<number>(resolve => { notifyFetched = resolve; });
  let cancelled = false;
  await page.route("**/api/v1/tasks", async route => {
    try {
      const response = await route.fetch();
      notifyFetched(response.status());
      await gate;
      await route.fulfill({ response });
    } catch (error) {
      notifyFetched(0);
      if (!cancelled) throw error;
    }
  });
  try {
    const aborted = page.waitForEvent("requestfailed", request => request.url().endsWith("/api/v1/tasks"));
    await page.getByRole("button", { name: "计算选区", exact: true }).click();
    await expect(page.getByText("正在识别并计算")).toBeVisible();
    expect(await fetched).toBe(200);
    await page.getByRole("button", { name: "草稿页", exact: true }).click();
    await page.getByRole("button", { name: "新建草稿页", exact: true }).click();
    expect((await aborted).failure()?.errorText).toContain("ERR_ABORTED");
    cancelled = true;
    await expect(page.getByRole("region", { name: "选区计算" })).toHaveCount(0);
    await page.getByRole("button", { name: "MathWriting 本地回放", exact: true }).click();
  } finally {
    unblock();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(page.getByRole("button", { name: "计算选区", exact: true })).toBeDisabled();
  await expect(page.getByRole("region", { name: "选区计算" })).toHaveCount(0);
});
