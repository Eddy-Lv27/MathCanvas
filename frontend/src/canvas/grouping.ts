import type { Bounds, DraftPage, MathRegion, Stroke } from "../types/ink";
import { clamp, expand, StrokeIndex, union } from "./geometry";

const SEARCH_MARGIN = 57;

function gap(aStart: number, aSize: number, bStart: number, bSize: number) {
  return Math.max(aStart, bStart) - Math.min(aStart + aSize, bStart + bSize);
}

function horizontalMark(box: Bounds) {
  return box.width >= 19 && box.width >= 3.4 * box.height;
}

function neighbors(a: Stroke, b: Stroke, consecutive: boolean) {
  const x = gap(a.bbox.x, a.bbox.width, b.bbox.x, b.bbox.width);
  const y = gap(a.bbox.y, a.bbox.height, b.bbox.y, b.bbox.height);
  const height = clamp(Math.max(a.bbox.height, b.bbox.height), 12, 64);
  if (x <= 0 && y <= 2) return true;

  const lastA = a.points[a.points.length - 1].t;
  const lastB = b.points[b.points.length - 1].t;
  const idleTime = Math.max(a.points[0].t - lastB, b.points[0].t - lastA);
  const nearbyInTime = idleTime <= 2500;
  if (x <= Math.max(13, height * (nearbyInTime ? 0.86 : 0.62)) &&
      y <= Math.max(3, height * 0.17)) return true;

  // Immediately adjacent strokes can include a wide character gap or a raised exponent.
  if (consecutive && idleTime <= 450 && ((x <= 32 && y <= 0) || (x <= 12 && y <= 9))) return true;

  // Two short, overlapping horizontal strokes can belong to the same written symbol.
  const narrow = Math.min(a.bbox.width, b.bbox.width);
  if (consecutive && nearbyInTime && narrow >= 7 && x < -0.55 * narrow && y <= Math.min(13, 1.15 * narrow) &&
      Math.max(a.bbox.width, b.bbox.width) <= narrow * 2.1 &&
      a.bbox.width >= 2.5 * a.bbox.height && b.bbox.width >= 2.5 * b.bbox.height) return true;

  // A fraction bar may link a numerator and a denominator across a larger vertical gap.
  const barWidth = Math.max(horizontalMark(a.bbox) ? a.bbox.width : 0, horizontalMark(b.bbox) ? b.bbox.width : 0);
  return barWidth > 0 && x < -2 && y <= Math.max(9, height * 0.48, Math.min(24, barWidth * 0.62));
}

export function groupPage(page: DraftPage, index = new StrokeIndex(page.strokes)): MathRegion[] {
  const order = new Map(page.strokes.map((stroke, i) => [stroke.id, i]));
  const parents = page.strokes.map((_, i) => i);

  function root(i: number) {
    while (i !== parents[i]) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  }

  page.strokes.forEach((stroke, i) => {
    for (const other of index.query(expand(stroke.bbox, SEARCH_MARGIN))) {
      const j = order.get(other.id)!;
      if (j >= i || !neighbors(stroke, other, i - j === 1)) continue;
      const a = root(i);
      const b = root(j);
      if (a !== b) parents[Math.max(a, b)] = Math.min(a, b);
    }
  });

  const groups = new Map<number, Stroke[]>();
  page.strokes.forEach((stroke, i) => {
    const anchor = root(i);
    const members = groups.get(anchor);
    if (members) members.push(stroke);
    else groups.set(anchor, [stroke]);
  });
  return [...groups.values()].map(strokes => ({
    id: strokes[0].id,
    pageId: page.id,
    revision: page.revision,
    strokeIds: strokes.map(stroke => stroke.id),
    bbox: strokes.map(stroke => stroke.bbox).reduce(union),
  }));
}

export function snapshotRegion(page: DraftPage, region: MathRegion) {
  if (region.pageId !== page.id || region.revision !== page.revision) return null;
  const ids = new Set(region.strokeIds);
  const strokes = page.strokes.filter(stroke => ids.has(stroke.id) && stroke.pageId === page.id);
  if (!strokes.length || strokes.length !== ids.size) return null;
  return {
    pageId: page.id, regionId: region.id, revision: page.revision,
    strokes, bbox: strokes.map(stroke => stroke.bbox).reduce(union),
  };
}

export function snapshotSelection(page: DraftPage, ids: ReadonlySet<string>) {
  const strokes = page.strokes.filter(stroke => ids.has(stroke.id));
  if (!strokes.length || strokes.length !== ids.size) return null;
  return snapshotRegion(page, {
    id: "selection-" + strokes[0].id, pageId: page.id, revision: page.revision,
    strokeIds: strokes.map(stroke => stroke.id), bbox: strokes.map(stroke => stroke.bbox).reduce(union),
  });
}
