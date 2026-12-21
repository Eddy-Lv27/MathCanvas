import { groupPage, snapshotRegion } from "./grouping";
import { groupSolveSelection } from "./solveRows";
import { expand, union } from "./geometry";
import type { InkSnapshot } from "./terminalEquals";
import type { Bounds, DraftPage, MathRegion } from "../types/ink";

export type CommandCandidate = {
  kind: "command";
  snapshot: InkSnapshot;
  target?: { snapshot: InkSnapshot; rows?: string[][] };
  anchor: Bounds;
  guard: Bounds;
};

function right(box: Bounds) {
  return box.x + box.width;
}

function bottom(box: Bounds) {
  return box.y + box.height;
}

function gap(a: number, b: number, c: number, d: number) {
  return Math.max(a, c) - Math.min(b, d);
}

function compact(region: MathRegion, minStrokes: number, aspect: number) {
  const { bbox: box, strokeIds } = region;
  return strokeIds.length >= minStrokes && strokeIds.length <= 32 && box.height >= 16 && box.height <= 170 &&
    box.width >= box.height * 0.36 && box.width <= box.height * aspect;
}

function joined(first: MathRegion, second: MathRegion): MathRegion {
  return { ...first, bbox: union(first.bbox, second.bbox), strokeIds: [...first.strokeIds, ...second.strokeIds] };
}

function includeColon(page: DraftPage, word: MathRegion): MathRegion {
  const { bbox: box } = word;
  const size = box.height;
  const dots = page.strokes.filter(({ bbox: dot }) => {
    const center = dot.y + dot.height / 2;
    return dot.width <= size * .23 && dot.height <= size * .24 &&
      dot.x >= right(box) - size * .1 && dot.x <= right(box) + size * .62 &&
      center >= box.y + size * .12 && center <= box.y + size * .86;
  });
  for (const upper of dots) {
    const lower = dots.find(stroke => Math.abs(stroke.bbox.x - upper.bbox.x) <= size * .13 &&
      stroke.bbox.y - upper.bbox.y >= size * .18 && stroke.bbox.y - upper.bbox.y <= size * .58);
    if (lower) return { ...word, bbox: union(box, union(upper.bbox, lower.bbox)),
      strokeIds: [...new Set([...word.strokeIds, upper.id, lower.id])] };
  }
  return word;
}

function score(command: Bounds, target: Bounds) {
  const dx = gap(command.x, right(command), target.x, right(target));
  const dy = gap(command.y, bottom(command), target.y, bottom(target));
  const h = command.height;
  if (target.width < Math.max(14, target.height * 0.65)) return Infinity;
  if (dx >= 5 && dx <= Math.max(65, h * 2.1) && dy <= -0.38 * Math.min(h, target.height)) {
    return dx + 0.25 * Math.abs(command.y + h / 2 - target.y - target.height / 2);
  }
  if (dy >= 5 && dy <= Math.max(55, h * 1.7) && dx <= 0.15 * h) {
    return dy + h * .65;
  }
  return Infinity;
}

function possibleSystem(command: Bounds, first: MathRegion, second: MathRegion) {
  const [upper, lower] = [first.bbox, second.bbox].sort((a, b) => a.y - b.y);
  const center = command.y + command.height / 2;
  const side = right(command) < Math.min(upper.x, lower.x) ||
    command.x > Math.max(right(upper), right(lower));
  const offset = Math.abs(upper.x - lower.x);
  return side && lower.y >= bottom(upper) && offset <= command.height * 0.7 &&
    center >= bottom(upper) - command.height * 0.3 && center <= lower.y + command.height * 0.3;
}

export function commandCandidates(page: DraftPage) {
  const candidates = new Map<string, CommandCandidate>();
  if (page.strokes.length < 10) return candidates;
  const regions = groupPage(page);
  const glyphs = regions.filter(region => compact(region, 4, 1.5)).sort((a, b) => a.bbox.x - b.bbox.x);
  const consumed = new Set<string>();
  const words: MathRegion[] = [];
  for (const first of glyphs) {
    if (consumed.has(first.id)) continue;
    const a = first.bbox;
    const next = glyphs.find(other => {
      const b = other.bbox;
      return !consumed.has(other.id) && b.x >= right(a) && b.x - right(a) <= a.height * 0.45 &&
        b.height >= a.height * 0.63 && a.height >= b.height * 0.63 &&
        gap(a.y, bottom(a), b.y, bottom(b)) <= -0.64 * Math.min(a.height, b.height);
    });
    if (!next) continue;
    const word = joined(first, next);
    if (!compact(word, 8, 2.8)) continue;
    consumed.add(first.id);
    consumed.add(next.id);
    words.push(word);
  }
  words.push(...regions.filter(region => !consumed.has(region.id) && compact(region, 6, 2.8)));

  for (const candidate of words) {
    const word = includeColon(page, candidate);
    const ids = new Set(word.strokeIds);
    const choices = regions.filter(region => region.strokeIds.length >= 4 && !region.strokeIds.some(id => ids.has(id)))
      .map(region => ({ region, score: score(word.bbox, region.bbox) }))
      .filter(choice => Number.isFinite(choice.score)).sort((a, b) => a.score - b.score);
    const [first, second] = choices;
    if (!first) continue;
    const snapshot = snapshotRegion(page, { ...word, id: "command-" + word.id });
    if (!snapshot) continue;

    let target: CommandCandidate["target"];
    if (second && possibleSystem(word.bbox, first.region, second.region)) {
      const both = snapshotRegion(page, joined(first.region, second.region));
      const grouped = both && groupSolveSelection(both);
      if (grouped && "rows" in grouped) target = grouped;
    } else if (!second || second.score - first.score >= Math.max(12, word.bbox.height * 0.3)) {
      const formula = snapshotRegion(page, first.region);
      const grouped = formula && groupSolveSelection(formula);
      if (grouped && "snapshot" in grouped) target = grouped;
    }
    const anchor = snapshot.bbox;
    candidates.set(snapshot.regionId, { kind: "command", snapshot, target, anchor,
      guard: expand(target ? union(anchor, target.snapshot.bbox) : anchor, 5) });
  }
  return candidates;
}
