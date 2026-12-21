import { expect, test } from "vitest";
import { makeStroke, union } from "./geometry";
import { groupSolveSelection } from "./solveRows";

type Point = [number, number];
const stroke = (id: string, points: readonly Point[], y = 0) => makeStroke(id, "page",
  points.map(([x, yy], t) => ({ x, y: y + yy, t, pressure: 1 })), 2, "#23342d");
const line = (tag: string, y: number) => [
  stroke(tag + "x", [[34, 21], [43, 40]], y),
  stroke(tag + "eq-1", [[53, 29], [72, 29]], y),
  stroke(tag + "eq-2", [[53, 37], [72, 37]], y),
  stroke(tag + "1", [[83, 21], [83, 42]], y),
];
const snapshot = (strokes: ReturnType<typeof stroke>[]) => ({
  pageId: "page", regionId: "selection", revision: 4, strokes, bbox: strokes.map(s => s.bbox).reduce(union),
});

test("groups top to bottom and excludes a spanning left brace from recognition only", () => {
  const brace = stroke("brace", [[21, 12], [15, 15], [14, 41], [8, 51], [14, 60], [15, 83], [21, 91]]);
  const upper = line("u-", 0);
  const lower = line("l-", 44);
  const source = snapshot([brace, ...lower, ...upper]);
  const grouped = groupSolveSelection(source);
  expect(grouped).toMatchObject({ rows: [upper.map(s => s.id), lower.map(s => s.id)] });
  expect("snapshot" in grouped && grouped.snapshot.strokes).not.toContain(brace);
  expect(source.strokes).toContain(brace);
});

test("leaves fraction and exponent ink in the single selected formula", () => {
  const formula = snapshot([
    ...line("main-", 25), stroke("power", [[44, 16], [49, 11]]),
    stroke("numerator", [[99, 34], [107, 30]]), stroke("bar", [[94, 50], [114, 50]]),
    stroke("denominator", [[98, 58], [107, 67]]),
  ]);
  expect(groupSolveSelection(formula)).toEqual({ snapshot: formula });
});

test("asks for a two-line selection when three plausible equations are selected", () => {
  expect(groupSolveSelection(snapshot([...line("one-", 0), ...line("two-", 52), ...line("three-", 107)])))
    .toHaveProperty("error");
});
