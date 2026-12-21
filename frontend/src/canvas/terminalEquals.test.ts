import { expect, test } from "vitest";
import { newPage } from "../services/drafts";
import { makeStroke, overlaps } from "./geometry";
import { answerPosition, sameInk, terminalCandidates } from "./terminalEquals";

const page = newPage("Test");
const stroke = (id: string, points: number[][], t = 0) => makeStroke(id, page.id,
  points.map(([x, y], i) => ({ x, y, t: t + i, pressure: 1 })), 2.5, "#23342d");
const body = stroke("left", [[30, 35], [35, 29], [35, 52]]);
const top = stroke("top", [[46, 36], [68, 37]], 100);
const bottom = stroke("bottom", [[68, 46], [46, 46]], 200);
const isolated = stroke("other", [[180, 80], [185, 100]], 300);
const candidates = (...strokes: typeof page.strokes) => terminalCandidates({ ...page, strokes });

test("keeps only the formula ink and accepts either order and writing direction for the bars", () => {
  const candidate = candidates(body, bottom, top, isolated).get("top")!;
  expect(candidate.snapshot.strokes.map(item => item.id)).toEqual(["left", "bottom", "top"]);
  expect(sameInk(candidate, candidates(body, bottom, top).get("top")!)).toBe(true);
  expect(sameInk(candidate, candidates(stroke("left", [[34, 35], [39, 52]]), bottom, top).get("top")!)).toBe(false);
});

test.each([
  ["single minus", [body, top]],
  ["isolated equals", [isolated, top, bottom]],
  ["vertical space between fraction bars", [body, top, stroke("far", [[46, 63], [68, 63]])]],
  ["crossed sign", [body, top, bottom, stroke("slash", [[48, 52], [63, 31]])]],
  ["less-than-or-equal with strokes through sign", [body, top, bottom, stroke("chevron", [[66, 26], [50, 36], [67, 43]])]],
  ["internal equals with right-hand ink", [body, top, bottom, stroke("right", [[81, 32], [86, 53]])]],
  ["two distant pen strokes", [body, top, stroke("late", [[46, 46], [68, 46]], 3800)]],
] as const)("%s does not trigger", (_label, strokes) => {
  expect(candidates(...strokes).size).toBe(0);
});

test("places each answer near its sign without touching the ink or a prior answer", () => {
  const equals = { x: 100, y: 75, width: 24, height: 10 };
  const occupied = [{ x: 130, y: 68, width: 90, height: 27 }, equals];
  const size = { width: 58, height: 31 };
  const first = answerPosition(equals, size, occupied);
  const second = answerPosition(equals, size, [...occupied, first]);
  expect(occupied.every(box => !overlaps(first, box) && !overlaps(second, box))).toBe(true);
  expect(overlaps(first, second)).toBe(false);
  expect(first.y).toBeGreaterThanOrEqual(equals.y - size.height);
  expect(second.y).toBeLessThan(equals.y + 2 * size.height);
});

test("keeps the answer visible when an equals sign is near the edge of the paper viewport", () => {
  const equals = { x: 355, y: 35, width: 25, height: 10 };
  const viewport = { x: 0, y: 0, width: 400, height: 200 };
  const answer = answerPosition(equals, { width: 65, height: 31 }, [equals], viewport);
  expect(answer.x + answer.width).toBeLessThan(400);
  expect(answer.y).toBeGreaterThan(45);
});

test("prefers the lower right of a handwritten command and fits the card near the paper edge", () => {
  const command = { x: 90, y: 50, width: 40, height: 40 };
  const size = { width: 125, height: 65 };
  const visible = { x: 0, y: 0, width: 380, height: 240 };
  expect(answerPosition(command, size, [command], visible, "below-right")).toEqual({ ...size, x: 140, y: 100 });
  const atEdge = { ...command, x: 325 };
  const shifted = answerPosition(atEdge, size, [atEdge], visible, "below-right");
  expect(shifted.y).toBeGreaterThan(atEdge.y + atEdge.height);
  expect(shifted.x + shifted.width).toBeLessThan(visible.width);
});
