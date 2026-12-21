import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { groupPage, snapshotRegion } from "../src/canvas/grouping";
import { parseDraft } from "../src/services/drafts";

test("imports real MathWriting traces and keeps separate formulas out of one snapshot", async ({ page }) => {
  const file = process.env.MATHCANVAS_REAL_INK;
  test.skip(!file, "Set MATHCANVAS_REAL_INK to the draft produced by prepare_replay.py");
  const [worksheet] = parseDraft(readFileSync(file!, "utf8")).pages;
  const groups = groupPage(worksheet);
  const sourceIds = new Set(worksheet.strokes.map(stroke => stroke.id.split("-")[1]));
  expect(sourceIds.size).toBe(3);
  expect(groups).toHaveLength(sourceIds.size);
  for (const region of groups) {
    const members = snapshotRegion(worksheet, region)!.strokes;
    expect(new Set(members.map(stroke => stroke.id.split("-")[1])).size).toBe(1);
  }
  await page.goto("/");
  await page.locator('input[type="file"]').setInputFiles(file!);
  await expect(page.getByRole("textbox", { name: "草稿名称" })).toHaveValue(worksheet.title);
  await expect(page.locator(".document-status")).toContainText(worksheet.strokes.length + " 笔");
  await expect(page.locator(".document-status")).toContainText(groups.length + " 组");
  const ink = page.getByRole("region", { name: "手写画布" }).locator("canvas").first();
  await expect.poll(() => ink.evaluate((element: HTMLCanvasElement) =>
    element.getContext("2d")!.getImageData(80, 80, 760, 325).data.some((value, i) => i % 4 === 3 && value > 0),
  )).toBe(true);
  console.log("MathWriting replay", worksheet.strokes.length, "strokes,", groups.length, "regions");
});
