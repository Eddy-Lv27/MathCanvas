import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { DraftDocument } from "../src/types/ink";
import { functionSamples, y } from "./commandInk";

type Point = [number, number];
type Task = { taskId: string; pageId: string; regionId: string; revision: number; strokes: { id: string }[] };
const ink = (page: Page) => page.getByRole("region", { name: "手写画布" });
const results = (page: Page) => page.getByTestId("automatic-result");
const liveInk = process.env.MATHCANVAS_REAL_INK;
const useGPU = process.env.MATHCANVAS_LIVE_GPU === "1" && !!liveInk;

async function stroke(page: Page, points: readonly Point[]) {
  const box = (await ink(page).boundingBox())!;
  const [[x, y], ...next] = points;
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  for (const [xx, yy] of next) await page.mouse.move(box.x + xx, box.y + yy);
  await page.mouse.up();
}

async function equals(page: Page, x: number, y: number) {
  for (const offset of [0, 10]) await stroke(page, [[x, y + offset], [x + 24, y + offset]]);
}

const sum: readonly Point[][] = [
  [[95, 118], [103, 109], [103, 139]],
  [[119, 124], [138, 124]],
  [[128, 115], [128, 133]],
  [[148, 118], [156, 109], [156, 139]],
];
const secondSum: readonly Point[][] = [
  [[95, 115], [99, 110], [106, 108], [112, 110], [116, 114], [116, 119], [111, 124], [103, 131], [97, 138], [119, 138]],
  [[131, 124], [150, 124]],
  [[140, 115], [140, 133]],
  [[162, 111], [170, 108], [177, 110], [181, 114], [179, 119], [170, 123],
    [179, 125], [182, 130], [180, 135], [175, 139], [167, 139], [162, 136]],
];

async function writeSum(page: Page, x = 0, y = 0) {
  for (const path of sum) await stroke(page, path.map(([a, b]) => [a + x, b + y]));
}

function mockAnswer(task: Task, text = "2") {
  return { taskId: task.taskId, pageId: task.pageId, regionId: task.regionId, revision: task.revision,
    status: "completed", recognized: { model: "test stub", latex: "1+1=" },
    result: { kind: "answer", text, latex: text, conditions: [] } };
}

test("ink correction can be undone, restored and chosen without changing the strokes", async ({ page }) => {
  // Test-only ink replies exercise both UI states. SymPy handles every text request.
  let tasks = 0;
  await page.route("**/api/v1/tasks", async route => {
    const request = route.request().postDataJSON() as Task;
    const { taskId, pageId, revision, regionId } = request;
    const ref = { taskId, pageId, revision, regionId };
    tasks++;
    if (tasks === 1) {
      const applied = "ln(10)=";
      const reply = await page.request.post("/api/v1/solve-text", { data: { task: ref, latex: applied } });
      await route.fulfill({ json: { ...await reply.json(),
        recognized: { model: "test stub", latex: "1n(10)=", correction: { applied, alternatives: [] } } } });
    } else {
      await route.fulfill({ status: 422, json: { ...ref, status: "failed",
        error: { code: "UNCERTAIN", message: "有几种可能的写法，请选择算式。" },
        recognized: { model: "test stub", latex: "2c(x)+3c(y))=", correction: {
          needsChoice: true, alternatives: ["2((x)+3c(y))=", "2c(x)+3((y))="],
        } },
      } });
    }
  });
  await page.goto("/");
  await writeSum(page);
  await equals(page, 170, 119);
  const first = results(page).first();
  await first.hover();
  await first.getByRole("button", { name: /计算详情/ }).click();
  const panel = page.getByRole("region", { name: "自动计算详情" });
  await expect(panel).toContainText("1n(10)=");
  await expect(panel.locator(".corrected-formula")).toContainText("ln(10)=");
  await expect(panel.getByLabel("更正算式")).toHaveValue("ln(10)=");
  await panel.getByRole("button", { name: "撤销纠正" }).click();
  await expect(first.getByRole("button", { name: "计算详情 10*n" })).toBeAttached();
  await expect(panel.getByLabel("更正算式")).toHaveValue("1n(10)=");
  await panel.getByRole("button", { name: "恢复自动纠正" }).click();
  await expect(first.getByRole("button", { name: "计算详情 log(10)" })).toBeAttached();
  await panel.getByRole("button", { name: "关闭计算结果" }).click();
  await writeSum(page, 0, 180);
  await equals(page, 170, 299);
  const next = results(page).nth(1);
  await next.getByRole("button", { name: "选择识别算式" }).click();
  await expect(panel.getByTestId("calculation-answer")).toHaveCount(0);
  const sent = page.waitForRequest("**/api/v1/solve-text");
  await panel.getByRole("button", { name: "选择 2((x)+3c(y))=" }).click();
  expect((await sent).postDataJSON()).toMatchObject({ action: "calculate", latex: "2((x)+3c(y))=" });
  await expect(next).toHaveAttribute("data-state", "completed");
  await expect(panel.getByLabel("更正算式")).toHaveValue("2((x)+3c(y))=");
  await expect(page.locator(".document-status")).toContainText("12 笔");
  expect(tasks).toBe(2);
});

test("provisional equals cancels an old request as soon as the right-hand stroke begins", async ({ page }) => {
  await page.goto("/");
  let cancelled = "";
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  await page.route("**/api/v1/tasks/*", async route => {
    if (route.request().method() === "DELETE") cancelled = route.request().url().split("/").at(-1)!;
    await route.fulfill({ json: { cancelled: true } });
  });
  // This transport-only test holds a deliberately stale successful reply.
  await page.route("**/api/v1/tasks", async route => {
    const task = route.request().postDataJSON() as Task;
    await gate;
    await route.fulfill({ json: mockAnswer(task) }).catch(() => {});
  });
  try {
    await writeSum(page);
    const sent = page.waitForRequest("**/api/v1/tasks");
    await equals(page, 170, 119);
    const request = await sent;
    const task = request.postDataJSON() as Task;
    expect(task.strokes).toHaveLength(6);
    expect(request.postDataJSON().trigger).toEqual({ type: "equals" });
    await expect(results(page)).toHaveCount(0);
    const box = (await ink(page).boundingBox())!;
    await page.mouse.move(box.x + 209, box.y + 113);
    await page.mouse.down();
    await expect(results(page)).toHaveCount(0);
    await expect.poll(() => cancelled).toBe(task.taskId);
    await page.mouse.move(box.x + 210, box.y + 139);
    await page.mouse.up();
  } finally {
    unblock();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(results(page)).toHaveCount(0);
  await expect(page.locator(".document-status")).toContainText("7 笔");
});

test("ordinary ink and a continued equation do not dispatch automatic tasks", async ({ page }) => {
  const tasks: Task[] = [];
  await page.route("**/api/v1/tasks", async route => {
    const task = route.request().postDataJSON() as Task;
    tasks.push(task);
    await route.fulfill({ json: mockAnswer(task) });
  });
  await page.goto("/");
  await writeSum(page);
  await stroke(page, [[170, 119], [194, 119]]);
  await page.waitForTimeout(450);
  expect(tasks).toHaveLength(0);
  await stroke(page, [[170, 129], [194, 129]]);
  await stroke(page, [[205, 116], [212, 135]]);
  await page.waitForTimeout(450);
  expect(tasks).toHaveLength(0);
  await expect(results(page)).toHaveCount(0);
});

test("the paper answer font and card follow the height of nearby handwriting", async ({ page }) => {
  await page.route("**/api/v1/tasks", route => route.fulfill({ json: mockAnswer(route.request().postDataJSON()) }));
  await page.goto("/");
  const draw = async (scale: number, offsetY: number) => {
    const bars: Point[][] = [[[170, 119], [194, 119]], [[170, 129], [194, 129]]];
    for (const path of [...sum, ...bars]) {
      await stroke(page, path.map(([x, y]) => [70 + (x - 70) * scale, offsetY + (y - 100) * scale]));
    }
  };
  await draw(.65, 85);
  await expect(results(page).first()).toHaveAttribute("data-state", "completed");
  await draw(1.75, 250);
  await expect(results(page).nth(1)).toHaveAttribute("data-state", "completed");
  const dimensions = await results(page).evaluateAll(boxes => boxes.map(box => ({
    font: parseFloat(getComputedStyle(box).fontSize), height: box.getBoundingClientRect().height,
    width: box.getBoundingClientRect().width,
  })));
  expect(dimensions[1].font).toBeGreaterThan(dimensions[0].font * 2);
  expect(dimensions[1].height).toBeGreaterThan(dimensions[0].height * 1.5);
  expect(dimensions[1].width).toBeGreaterThan(dimensions[0].width * 1.5);
});

test("a mismatched result and an API timeout can be retried independently of a neighboring answer", async ({ page }) => {
  let call = 0;
  await page.route("**/api/v1/tasks", async route => {
    const task = route.request().postDataJSON() as Task;
    call++;
    if (call === 2) {
      await route.fulfill({ status: 504, json: { ...mockAnswer(task), status: "failed",
        error: { code: "TIMEOUT", message: "本次任务超时，请重试。" } } });
    } else {
      await route.fulfill({ json: mockAnswer(call === 3 ? { ...task, revision: task.revision - 1 } : task) });
    }
  });
  await page.goto("/");
  await writeSum(page);
  await equals(page, 170, 119);
  await expect(results(page)).toHaveAttribute("data-state", "completed");
  await writeSum(page, 0, 180);
  await equals(page, 170, 299);
  const other = results(page).nth(1);
  await expect(other).toHaveAttribute("data-state", "failed");
  await other.hover();
  await other.getByRole("button", { name: "查看计算问题" }).click();
  const detail = page.getByRole("region", { name: "自动计算详情" });
  await expect(detail).toContainText("本次任务超时");
  await detail.getByRole("button", { name: "重试", exact: true }).click();
  await expect(detail).toContainText("笔迹版本不匹配");
  await detail.getByRole("button", { name: "重试", exact: true }).click();
  await expect(other).toHaveAttribute("data-state", "completed");
  await detail.getByRole("button", { name: "移除", exact: true }).click();
  await expect(results(page)).toHaveCount(1);
  await expect(results(page)).toHaveAttribute("data-state", "completed");
  await expect(page.locator(".document-status")).toContainText("12 笔");
});

test("the client deadline cancels an unresponsive request and ignores its late answer", async ({ page }) => {
  await page.goto("/");
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  await page.route("**/api/v1/tasks", async route => {
    await gate;
    await route.fulfill({ json: mockAnswer(route.request().postDataJSON() as Task) }).catch(() => {});
  });
  await page.route("**/api/v1/tasks/*", route => route.fulfill({ json: { cancelled: true } }));
  try {
    await writeSum(page);
    const sent = page.waitForRequest("**/api/v1/tasks");
    const cancelled = page.waitForRequest(request => request.method() === "DELETE", { timeout: 4500 });
    await equals(page, 170, 119);
    const task = (await sent).postDataJSON();
    expect((await cancelled).url()).toMatch(new RegExp("/" + task.taskId + "$"));
    await expect(results(page)).toHaveAttribute("data-state", "failed");
  } finally {
    unblock();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(results(page)).toHaveAttribute("data-state", "failed");
  await results(page).hover();
  await results(page).getByRole("button", { name: "查看计算问题" }).click();
  await expect(page.getByRole("region", { name: "自动计算详情" })).toContainText("本次请求超时");
});

test("real GPU recognizes terminal equals and a text correction replaces only the generated answer", async ({ page }) => {
  test.skip(!useGPU, "Requires the local GPU worker and MathWriting replay");
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles(liveInk!);
  await expect(page.locator(".document-status")).toContainText("32 笔");
  const response = page.waitForResponse("**/api/v1/tasks");
  await equals(page, 295, 136);
  const received = await response;
  expect(received.status()).toBe(200);
  expect(received.request().postDataJSON().strokes).toHaveLength(14);
  expect((await received.json()).recognized).toMatchObject({
    device: "gpu:0", latex: String.raw`1+x+\frac{x^{2}}{2}=`,
  });
  const answer = results(page);
  await expect(answer).toHaveAttribute("data-state", "completed");
  const math = answer.locator("math");
  await expect(math.locator("mfrac")).toBeVisible();
  await expect(math).toHaveCSS("font-family", /Segoe Print/);
  const anchor = (await answer.boundingBox())!;
  const canvas = (await ink(page).boundingBox())!;
  expect(anchor.x - canvas.x).toBeGreaterThan(292);
  expect(anchor.x - canvas.x > 319 || anchor.y - canvas.y > 157).toBe(true);
  const details = answer.getByRole("button", { name: "计算详情 x**2/2 + x + 1" });
  await expect(answer).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(answer).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(details).toHaveCSS("opacity", "0");
  await answer.hover();
  await expect(answer).toHaveCSS("background-color", "rgb(237, 245, 238)");
  await expect(details).toHaveCSS("opacity", "1");
  await page.getByLabel("草稿名称").hover();
  await expect(details).toHaveCSS("opacity", "0");
  await details.focus();
  await expect(details).toHaveCSS("opacity", "1");
  await details.press("Enter");
  const detail = page.getByRole("region", { name: "自动计算详情" });
  await detail.getByLabel("更正算式").fill("(x^2-1)/(x-1)");
  const patched = page.waitForResponse("**/api/v1/solve-text");
  await detail.getByRole("button", { name: "按更正计算" }).click();
  expect((await patched).status()).toBe(200);
  await expect(detail.getByTestId("calculation-answer").locator("span[aria-label]")).toHaveAttribute("aria-label", "x + 1");
  await expect(detail.getByRole("list", { name: "定义域条件" })).toBeVisible();
  await expect(page.locator(".document-status")).toContainText("34 笔");
  await detail.getByRole("button", { name: "关闭计算结果" }).click();
  await page.getByRole("button", { name: "手形", exact: true }).click();
  const beforePan = (await results(page).boundingBox())!;
  await stroke(page, [[450, 220], [480, 250]]);
  const shifted = (await results(page).boundingBox())!;
  expect(shifted.x).toBeCloseTo(beforePan.x + 30, 0);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(results(page)).toHaveCount(0);
  await expect(page.locator(".document-status")).toContainText("33 笔");
});

test("real GPU calculates handwritten trigonometry and logarithms on the paper", async ({ page }) => {
  test.skip(process.env.MATHCANVAS_LIVE_GPU !== "1", "Requires the local GPU worker");
  await page.goto("/");
  for (const [index, sample] of functionSamples.entries()) {
    const top = 100 + index * 150;
    for (const path of sample.paths) await stroke(page, path.map(([x, y]) => [x + 95, y + top]));
    const pending = page.waitForResponse("**/api/v1/tasks");
    await equals(page, sample.equalsX + 95, top + 13);
    const response = await pending;
    const body = await response.json();
    expect(body, JSON.stringify(body)).toMatchObject({ status: "completed", recognized: { device: "gpu:0" },
      result: { text: sample.answer } });
    await expect(results(page).nth(index).locator(`span[aria-label="${sample.answer}"]`)).toBeVisible();
  }
});

test("real GPU hides function prefixes, defers polynomials, and removes an answer without erasing ink", async ({ page }) => {
  test.skip(!useGPU, "Requires the local GPU worker and MathWriting replay");
  await page.goto("/");
  const automaticReply = () => page.waitForResponse(reply => reply.url().endsWith("/api/v1/tasks") &&
    reply.request().postDataJSON()?.trigger?.type === "equals");
  for (const path of y) await stroke(page, path.map(([a, b]) => [a + 95, b + 85]));
  const ignored = automaticReply();
  await equals(page, 130, 96);
  const prefix = await (await ignored).json();
  expect(prefix, JSON.stringify(prefix)).toMatchObject({ status: "ignored", recognized: { device: "gpu:0" } });
  await expect(results(page)).toHaveCount(0);

  const source: DraftDocument = JSON.parse(await readFile(liveInk!, "utf8"));
  const notebook = source.pages[0];
  const original = notebook.strokes.filter(stroke => stroke.id.startsWith("mw-0255dc5b14261907-"));
  const shifted = original.map(stroke => ({ ...stroke, id: "copy-" + stroke.id,
    points: stroke.points.map(point => ({ ...point, y: point.y + 240, t: point.t + 1_000_000 })) }));
  const replay = { ...source, pages: [{ ...notebook, strokes: [...original, ...shifted] }] };
  page.once("dialog", dialog => dialog.accept());
  await page.locator('input[type="file"]').setInputFiles({ name: "polynomial-replay.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(replay)) });
  await expect(page.locator(".document-status")).toContainText("24 笔");

  async function polynomial(offset: number) {
    const response = automaticReply();
    await equals(page, 295, 136 + offset);
    const lastStroke = performance.now();
    const body = await (await response).json();
    expect(body, JSON.stringify(body)).toMatchObject({ status: "completed",
      result: { polynomial: true, text: "x**2/2 + x + 1" } });
    return lastStroke;
  }

  await polynomial(0);
  await expect(results(page)).toHaveCount(0);
  await stroke(page, [[345, 128], [338, 135], [339, 148], [345, 154], [352, 149], [354, 135], [350, 128], [345, 128]]);
  const lastStroke = await polynomial(240);
  await expect(results(page)).toHaveCount(0);
  await expect(results(page)).toHaveAttribute("data-state", "completed");
  expect(performance.now() - lastStroke).toBeGreaterThanOrEqual(1950);
  const count = await page.locator(".document-status").getByText(/^[0-9]+ 笔$/).innerText();
  await results(page).hover();
  await results(page).getByRole("button", { name: "移除结果" }).click();
  await expect(results(page)).toHaveCount(0);
  await expect(page.locator(".document-status")).toContainText(count);
});

test("records warm RTX 4070 browser latency from final pointer-up to rendered outcome", async ({ page }) => {
  const out = process.env.MATHCANVAS_PHASE3_OUT;
  test.skip(!useGPU || !out, "Set MATHCANVAS_PHASE3_OUT to run the repeatable browser benchmark");
  test.setTimeout(150_000);
  const cases = [
    { id: "mathwriting-0255dc5b14261907", x: 295, y: 136, expected: "x**2/2 + x + 1" },
    { id: "synthetic-1-plus-1", x: 170, y: 119, paths: sum, expected: "2" },
    { id: "synthetic-2-plus-3", x: 195, y: 119, paths: secondSum, expected: "5" },
    { id: "mathwriting-00fee560e6c9af79", x: 784, y: 136, error: "UNSUPPORTED" },
    { id: "mathwriting-02de91b624143438", x: 402, y: 319, error: "UNSUPPORTED" },
  ];
  const health = await (await page.request.get("/api/v1/health")).json();
  expect(health.models[0]).toMatchObject({ name: "UniMERNet", state: "ready", device: "gpu:0" });
  const rows = [];
  for (const sample of cases) {
    for (let run = 0; run < (sample.error ? 5 : 10); run++) {
      await page.goto("/");
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      if (sample.paths) {
        for (const path of sample.paths) await stroke(page, path);
      } else {
        await page.locator('input[type="file"]').setInputFiles(liveInk!);
        await expect(page.locator(".document-status")).toContainText("32 笔");
      }
      await page.evaluate(() => {
        let penUp = 0;
        const canvas = document.querySelector(".ink-canvas")!;
        canvas.addEventListener("pointerup", () => { penUp = performance.now(); }, true);
        const observer = new MutationObserver(() => {
          if (!canvas.querySelector('[data-testid="automatic-result"]:is([data-state="completed"], [data-state="failed"])')) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            canvas.setAttribute("data-test-render-ms", (performance.now() - penUp).toFixed(3));
          }));
        });
        observer.observe(canvas, { subtree: true, childList: true, attributes: true });
      });
      const reply = page.waitForResponse(response => response.url().endsWith("/api/v1/tasks") &&
        response.request().postDataJSON()?.trigger?.type === "equals", { timeout: 3800 }).catch(() => null);
      await equals(page, sample.x, sample.y);
      const received = await reply;
      const data = received ? await received.json() : {};
      const rendered = await ink(page).getAttribute("data-test-render-ms");
      const outcome = rendered ?? await expect.poll(() => ink(page).getAttribute("data-test-render-ms"),
        { timeout: 3500 }).not.toBeNull().then(() => ink(page).getAttribute("data-test-render-ms"), () => null);
      rows.push({ sample: sample.id, run: run + 1, expected: sample.expected ?? sample.error,
        answer: data.result?.text, error: data.error?.code, recognized: data.recognized?.latex,
        timingsMs: data.timingsMs, penUpToPaintMs: outcome === null ? null : Number(outcome),
        httpStatus: received?.status() ?? null,
        passed: outcome !== null && (sample.error ? data.error?.code === sample.error : data.result?.text === sample.expected) });
    }
  }
  const durations = rows.filter(row => row.passed && row.answer).map(row => row.penUpToPaintMs!).sort((a, b) => a - b);
  const percentile = (p: number) => durations[Math.ceil(durations.length * p) - 1] ?? null;
  const summary = { count: rows.length, passed: rows.filter(row => row.passed).length, successfulAnswers: durations.length,
    p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: durations.at(-1) ?? null };
  await mkdir(dirname(out!), { recursive: true });
  await writeFile(out!, JSON.stringify({ health, summary, rows }, null, 2) + "\n");
  console.log(summary);
  expect(rows.every(row => row.passed)).toBe(true);
});
