import { contains, expand, overlaps, pointBounds, StrokeIndex, union } from "./geometry";
import { groupPage, snapshotRegion } from "./grouping";
import type { Bounds, DraftPage, Stroke } from "../types/ink";

export type InkSnapshot = NonNullable<ReturnType<typeof snapshotRegion>>;
export type EqualsCandidate = {
  kind: "equals";
  snapshot: InkSnapshot;
  equals: Bounds;
  guard: Bounds;
};

export function isBar(stroke: Stroke) {
  const points = stroke.points;
  const first = points[0];
  const last = points.at(-1)!;
  const box = pointBounds(points);
  return box.width >= 7 && box.width >= box.height * 4 &&
    Math.abs(last.x - first.x) >= box.width * 0.8;
}

function right(box: Bounds) {
  return box.x + box.width;
}

export function matchingBars(a: Stroke, b: Stroke) {
  const narrow = Math.min(a.bbox.width, b.bbox.width);
  const wide = Math.max(a.bbox.width, b.bbox.width);
  const gap = b.bbox.y - a.bbox.y - a.bbox.height;
  const overlap = Math.min(right(a.bbox), right(b.bbox)) - Math.max(a.bbox.x, b.bbox.x);
  const timeDifference = Math.abs(a.points.at(-1)!.t - b.points.at(-1)!.t);
  return b.bbox.y > a.bbox.y && narrow >= wide * 0.6 && overlap >= narrow * 0.72 &&
    gap >= -1 && gap <= narrow * 0.62 &&
    gap + Math.min(a.bbox.height, b.bbox.height) >= wide * 0.12 && timeDifference <= 3000;
}

export function terminalCandidates(page: DraftPage) {
  const candidates = new Map<string, EqualsCandidate>();
  if (page.strokes.length < 3) return candidates;
  const bars = page.strokes.filter(isBar);
  if (bars.length < 2) return candidates;
  const barSet = new Set(bars);
  const index = new StrokeIndex(page.strokes);
  const byStroke = new Map(groupPage(page, index).flatMap(region => region.strokeIds.map(id => [id, region] as const)));

  for (const a of bars) {
    const nearby = index.query(expand(a.bbox, a.bbox.width * 0.85));
    for (const b of nearby) {
      if (!barSet.has(b) || !matchingBars(a, b)) continue;
      const narrow = Math.min(a.bbox.width, b.bbox.width);
      const wide = Math.max(a.bbox.width, b.bbox.width);

      const equals = union(a.bbox, b.bbox);
      const pitch = Math.max(16, wide);
      const center = equals.y + equals.height / 2;
      const continuation = { x: right(equals) - 1, y: center - pitch * 0.9,
        width: Math.max(65, pitch * 3.2), height: pitch * 2.15 };
      const signBox = { x: equals.x + narrow * 0.24, y: equals.y - 1,
        width: equals.width - narrow * 0.48, height: equals.height + 2 };
      if ([...index.query(continuation), ...index.query(signBox)].some(stroke => stroke !== a && stroke !== b)) continue;

      const source = byStroke.get(a.id)!;
      const other = byStroke.get(b.id)!;
      const ids = new Set([...source.strokeIds, ...other.strokeIds]);
      const left = { x: equals.x - pitch * 1.85, y: center - pitch * 0.8,
        width: pitch * 1.85 + 1, height: pitch * 1.6 };
      const body = index.query(left).filter(stroke => stroke !== a && stroke !== b &&
        stroke.bbox.x < equals.x - 2 && right(stroke.bbox) <= equals.x + narrow * 0.23);
      if (!body.length) continue;
      if (!body.some(stroke => ids.has(stroke.id))) {
        const nearest = body.reduce((best, stroke) => right(stroke.bbox) > right(best.bbox) ? stroke : best);
        for (const id of byStroke.get(nearest.id)!.strokeIds) ids.add(id);
      }
      const snapshot = snapshotRegion(page, {
        pageId: page.id, revision: page.revision, id: a.id, strokeIds: [...ids], bbox: equals,
      });
      if (!snapshot || snapshot.strokes.some(stroke => stroke !== a && stroke !== b &&
          right(stroke.bbox) > right(equals) + 1)) continue;
      candidates.set(a.id, { kind: "equals", snapshot, equals, guard: union(expand(snapshot.bbox, 5), continuation) });
    }
  }
  return candidates;
}

export function sameInk(first: { snapshot: InkSnapshot }, second: { snapshot: InkSnapshot }) {
  return first.snapshot.strokes.length === second.snapshot.strokes.length &&
    first.snapshot.strokes.every((stroke, i) => stroke === second.snapshot.strokes[i]);
}

export function answerPosition(equals: Bounds, size: { width: number; height: number },
                               occupied: readonly Bounds[], visible?: Bounds,
                               placement: "right" | "below-right" = "right"): Bounds {
  const row = equals.y + (equals.height - size.height) / 2;
  const x = right(equals) + 10;
  const y = equals.y + equals.height + 10;
  const rightOptions = [
    { ...size, x, y: row },
    { ...size, x: x + size.width + 8, y: row },
    { ...size, x: equals.x, y },
    { ...size, x: equals.x - size.width - 10, y },
  ];
  const fittedX = visible ? Math.max(visible.x + 4, Math.min(x, right(visible) - size.width - 4)) : x;
  const options = placement === "below-right" ? [
    { ...size, x, y },
    { ...size, x: fittedX, y },
    { ...size, x: equals.x, y },
    { ...size, x: fittedX, y: equals.y - size.height - 10 },
    ...rightOptions,
  ] : rightOptions;
  const free = (box: Bounds) => occupied.every(item => !overlaps(expand(box, 3), item));
  const onScreen = (box: Bounds) => !visible || (contains(visible, box) &&
    contains(visible, { x: right(box), y: box.y + box.height }));
  const available = options.find(box => onScreen(box) && free(box)) ?? options.find(free);
  if (available) return available;
  let below = { ...size, x: placement === "below-right" ? fittedX : equals.x, y };
  while (!free(below)) below = { ...below, y: below.y + size.height + 8 };
  return below;
}
