import type { Stroke } from "../types/ink";
import { union } from "./geometry";
import { isBar, matchingBars } from "./terminalEquals";
import type { InkSnapshot } from "./terminalEquals";

type SolveSelection = { snapshot: InkSnapshot; rows?: string[][] } | { error: string };

function leftBrace(strokes: readonly Stroke[]) {
  const height = strokes.map(stroke => stroke.bbox).reduce(union).height;
  return strokes.find(stroke => {
    const { x, y, width, height: h } = stroke.bbox;
    if (h < height * .78 || width < 5 || width > h * .4 ||
        strokes.some(other => other !== stroke && other.bbox.x < x + width - 2)) return false;
    const first = stroke.points[0];
    const last = stroke.points.at(-1)!;
    if (Math.abs(first.y - last.y) < h * .7 || Math.min(first.x, last.x) < x + width * .55) return false;
    return stroke.points.some(point => point.y > y + h * .35 && point.y < y + h * .65 &&
      point.x < x + width * .35);
  });
}

function containsEquality(strokes: readonly Stroke[]) {
  if (strokes.length < 4) return false;
  const bars = strokes.filter(isBar);
  return bars.some(a => bars.some(b => matchingBars(a, b) &&
    strokes.some(stroke => stroke.bbox.x + stroke.bbox.width < a.bbox.x + 2) &&
    strokes.some(stroke => stroke.bbox.x > a.bbox.x + a.bbox.width - 2)));
}

export function groupSolveSelection(snapshot: InkSnapshot): SolveSelection {
  if (snapshot.strokes.length > 192) return { error: "选区笔画过多，请缩小选区或输入算式。" };
  if (snapshot.strokes.length < 8) return { snapshot };
  const brace = leftBrace(snapshot.strokes);
  const strokes = snapshot.strokes.filter(stroke => stroke !== brace);
  const byY = [...strokes].sort((a, b) => a.bbox.y - b.bbox.y);
  let bottom = -Infinity;
  let cut: number | undefined;
  for (let i = 1; i < byY.length; i++) {
    const previous = byY[i - 1].bbox;
    bottom = Math.max(bottom, previous.y + previous.height);
    const top = byY[i].bbox.y;
    if (top - bottom < 4 || i < 4 || byY.length - i < 4) continue;
    const upper = byY.slice(0, i);
    const lower = byY.slice(i);
    const [a, b] = [upper, lower].map(row => row.map(stroke => stroke.bbox).reduce(union));
    const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    if (overlap < Math.min(a.width, b.width) * .5 || !containsEquality(upper) || !containsEquality(lower)) continue;
    if (cut !== undefined) return { error: "无法确定方程组的两行，请只圈选两行，或输入算式。" };
    cut = top;
  }
  if (cut === undefined) return { snapshot };
  const upper = strokes.filter(stroke => stroke.bbox.y < cut);
  const lower = strokes.filter(stroke => stroke.bbox.y >= cut);
  return { snapshot: { ...snapshot, strokes }, rows: [upper, lower].map(row => row.map(stroke => stroke.id)) };
}
