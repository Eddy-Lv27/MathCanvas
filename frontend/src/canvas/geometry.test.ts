import { describe, expect, it } from "vitest";
import type { DraftPage, XY } from "../types/ink";
import { groupPage, snapshotRegion } from "./grouping";
import { hitsStroke, makeStroke, screenToDocument, StrokeIndex, touchesPolygon, zoomAt } from "./geometry";
import { newPage } from "../services/drafts";

function line(page: DraftPage, id: string, a: XY, b: XY, t = 10) {
  return makeStroke(id, page.id, [{ ...a, t, pressure: 1 }, { ...b, t: t + 10, pressure: 1 }], 2, "#23342d");
}

describe("ink geometry", () => {
  it("keeps a document coordinate under the cursor when zooming", () => {
    const view = { x: 16, y: -20, scale: 1.25 };
    const cursor = { x: 70, y: 120 };
    expect(screenToDocument(cursor, zoomAt(view, cursor, 2.5))).toEqual(screenToDocument(cursor, view));
    expect(zoomAt(view, cursor, 10).scale).toBe(4);
  });

  it("hits a stroke crossed between eraser events and includes tap dots", () => {
    const page = newPage();
    const stroke = line(page, "line", { x: 50, y: 0 }, { x: 50, y: 100 });
    const dot = makeStroke("dot", page.id, [{ x: 75, y: 50, t: 10, pressure: 1 }], 2, "#23342d");
    expect(hitsStroke(stroke, { x: 0, y: 50 }, { x: 100, y: 50 }, 5)).toBe(true);
    expect(hitsStroke(dot, { x: 0, y: 50 }, { x: 100, y: 50 }, 5)).toBe(true);
    expect(hitsStroke(stroke, { x: 0, y: 120 }, { x: 100, y: 120 }, 5)).toBe(false);
  });

  it("selects a line crossing the lasso even with both ends outside", () => {
    const stroke = line(newPage(), "line", { x: 0, y: 10 }, { x: 60, y: 10 });
    const box = [{ x: 15, y: 5 }, { x: 35, y: 5 }, { x: 35, y: 15 }, { x: 15, y: 15 }];
    expect(touchesPolygon(stroke, box)).toBe(true);
  });

  it("preserves query order and considers very large indexed strokes", () => {
    const page = newPage();
    const large = line(page, "large", { x: -30_000, y: -30_000 }, { x: 30_000, y: 30_000 });
    const nearby = line(page, "near", { x: -1, y: -5 }, { x: 9, y: 5 });
    const far = line(page, "far", { x: 130, y: 100 }, { x: 140, y: 101 });
    expect(new StrokeIndex([large, nearby, far]).query({ x: -3, y: -10, width: 14, height: 20 }))
      .toEqual([large, nearby]);
  });
});

describe("local formula regions", () => {
  it("keeps the fraction together while separating nearby rows and columns", () => {
    const page = newPage();
    const number = line(page, "numerator", { x: 34, y: 18 }, { x: 37, y: 36 });
    const bar = line(page, "bar", { x: 17, y: 45 }, { x: 64, y: 45 });
    const denominator = line(page, "denominator", { x: 36, y: 54 }, { x: 41, y: 72 });
    const right = line(page, "right", { x: 141, y: 27 }, { x: 145, y: 52 });
    const below = line(page, "below", { x: 35, y: 107 }, { x: 36, y: 139 });
    const populated = { ...page, strokes: [number, bar, denominator, right, below] };
    expect(groupPage(populated).map(region => region.strokeIds))
      .toEqual([["numerator", "bar", "denominator"], ["right"], ["below"]]);
  });

  it("builds an ink-only snapshot and invalidates stale or wrong-page regions", () => {
    const page = newPage();
    const ink = line(page, "ink", { x: 1, y: 1 }, { x: 4, y: 9 });
    const populated = { ...page, paper: "dots" as const, strokes: [ink], results: [{ id: "system" }] };
    const [region] = groupPage(populated);
    const snapshot = snapshotRegion(populated, region);
    expect(snapshot?.strokes).toEqual([ink]);
    expect(snapshot).not.toHaveProperty("results");
    expect(snapshot).not.toHaveProperty("paper");
    expect(snapshotRegion({ ...populated, revision: 1 }, region)).toBeNull();
    expect(snapshotRegion(newPage(), region)).toBeNull();
  });

  it("links a quickly written exponent and leaves a wider gap between expressions", () => {
    const page = newPage();
    const base = line(page, "base", { x: 40, y: 80 }, { x: 57, y: 100 }, 0);
    const raised = line(page, "raised", { x: 64, y: 60 }, { x: 76, y: 74 }, 120);
    const next = line(page, "next", { x: 110, y: 72 }, { x: 128, y: 92 }, 280);
    const other = line(page, "other", { x: 170, y: 74 }, { x: 190, y: 92 }, 420);
    expect(groupPage({ ...page, strokes: [base, raised, next, other] }).map(region => region.strokeIds))
      .toEqual([["base", "raised", "next"], ["other"]]);
  });

  it("keeps two unequal horizontal bars together across their writing gap", () => {
    const page = newPage();
    const top = line(page, "top", { x: 22, y: 35 }, { x: 32, y: 35 }, 120);
    const bottom = line(page, "bottom", { x: 19, y: 47 }, { x: 35, y: 47 }, 330);
    expect(groupPage({ ...page, strokes: [top, bottom] }).map(region => region.strokeIds)).toEqual([["top", "bottom"]]);
  });
});
