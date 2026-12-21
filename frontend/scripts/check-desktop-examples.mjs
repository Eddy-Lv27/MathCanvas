// Optional one-pass demonstration with synthetic test strokes and the installed recognition workers.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { functionSamples, equals, jie, colon, y, two } from "../tests/commandInk.ts";

export async function captureExamples(page, folder, { draft, fixture, placeCue, cases }) {
  const input = await page.context().newCDPSession(page);
  await input.send("Emulation.setDeviceMetricsOverride", { width: 1110, height: 830, deviceScaleFactor: 2, mobile: false });
  const save = async (name, target = page) => {
    await page.getByLabel("草稿名称").hover();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await target.screenshot({ path: resolve(folder, name + ".png") });
  };
  const panel = page.getByRole("region", { name: "绘图", exact: true });
  const graphs = [];
  for (const [source, name] of [["y=ln(x^2-1)", "log"], ["f(x)=sin(x)", "sine"]]) {
    await panel.getByRole("textbox", { name: "函数算式" }).fill(source);
    await panel.getByRole("button", { name: "绘制图像", exact: true }).click();
    await expect(panel.locator(".function-graph-board svg")).toBeVisible();
    await expect(panel.getByTestId("function-graph")).toHaveAttribute("aria-label", name === "log" ? /ln/ : /sin/);
    await save(name, panel);
    graphs.push(await panel.getByTestId("function-graph").getAttribute("aria-label"));
  }
  await panel.getByRole("button", { name: "关闭计算结果" }).click();

  async function open(title, body, scale, paper = "dots") {
    const doc = draft({ body }, 0);
    Object.assign(doc.pages[0], { title, paper, viewport: { x: 0, y: 0, scale } });
    await page.locator('input[type="file"]').setInputFiles({ name: "demo.mathcanvas.json",
      mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await expect(page.getByLabel("草稿名称")).toHaveValue(title);
    return async (paths, action) => {
      const response = page.waitForResponse(r => r.url().endsWith("/api/v1/tasks") &&
        r.request().postDataJSON().action === action, { timeout: 7500 });
      await placeCue(page, input, paths.map(stroke => stroke.map(([x, y]) => [x * scale, y * scale])));
      return (await response).json();
    };
  }
  const canvas = page.locator(".ink-canvas");
  const scale = 2;
  const sheet = await open("三角函数与对数", fixture(
    [functionSamples[0].paths, 70, 50], [functionSamples[1].paths, 70, 148],
    [cases.find(sample => sample.id === "algebra").body, -20, 149]), scale);
  const answers = [];
  for (const [index, [left, top, expected]] of [[218, 54, "-1"], [179, 152, "1"], [204, 252, "5*x"]].entries()) {
    const response = await sheet(fixture([equals, left, top]), "calculate");
    assert.equal(response.result?.text, expected, JSON.stringify(response));
    answers.push({ original: response.recognized.latex, result: response.result.text });
    await expect(page.locator('[data-testid="automatic-result"][data-state="completed"]')).toHaveCount(index + 1);
  }
  await save("calculation");
  await save("formulas", canvas);
  const graphHead = await open("函数定义", fixture([y, 95, 85]), 2, "grid");
  const prefix = await graphHead(fixture([equals, 130, 86]), "calculate");
  assert.equal(prefix.status, "ignored");
  await save("prefix", canvas);

  const upperX = [[[0, 0], [22, 30]], [[22, 0], [0, 30]]];
  const solve = await open("识别与纠正", fixture([upperX, 65, 95], [equals, 100, 95], [two, 135, 95]), 2.5);
  const result = await solve(fixture([jie, 198, 88], [colon, 251, 100]), "command");
  assert.deepEqual(result.result?.values, [["2"]], JSON.stringify(result));
  const answer = page.getByTestId("command-result");
  await answer.hover();
  await answer.getByRole("button", { name: "手写指令详情" }).click();
  const details = page.getByRole("region", { name: "手写指令详情" });
  await expect(details).toContainText("识别原式");
  await save("correction");
  await save("details", details);
  return { graphs, answers, prefix: prefix.status, equation: result.recognized, solution: result.result.text };
}
