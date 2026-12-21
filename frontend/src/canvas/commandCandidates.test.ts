import { expect, test } from "vitest";
import { newPage } from "../services/drafts";
import { makeStroke } from "./geometry";
import { commandCandidates } from "./commandCandidates";

const page = newPage("命令测试");
function stroke(id: string, coords: [[number, number], [number, number]], x: number, y: number) {
  return makeStroke(id, page.id, coords.map(([a, b], t) => ({ x: x + a, y: y + b, t, pressure: 1 })), 2.5, "#23342d");
}
function block(tag: string, x: number, y: number) {
  return [
    stroke(tag + "a", [[1, 1], [1, 33]], x, y), stroke(tag + "b", [[0, 2], [31, 2]], x, y),
    stroke(tag + "c", [[31, 2], [31, 33]], x, y), stroke(tag + "d", [[0, 33], [31, 33]], x, y),
    stroke(tag + "e", [[7, 8], [24, 27]], x, y), stroke(tag + "f", [[24, 8], [7, 27]], x, y),
  ];
}
function formula(tag: string, x: number, y: number) {
  return [
    stroke(tag + "x", [[2, 2], [8, 30]], x, y),
    stroke(tag + "bar1", [[20, 10], [40, 10]], x, y),
    stroke(tag + "bar2", [[20, 20], [40, 20]], x, y),
    stroke(tag + "n", [[51, 1], [55, 29]], x, y),
  ];
}

test("separates neighboring formula and cue ink on either side", () => {
  for (const [commandX, formulaX] of [[30, 114], [152, 54]]) {
    const candidates = commandCandidates({ ...page,
      strokes: [...block("cue-", commandX, 100), ...formula("eq-", formulaX, 102)] });
    const candidate = [...candidates.values()][0];
    expect(candidate.snapshot.strokes.map(item => item.id).every(id => id.startsWith("cue-"))).toBe(true);
    expect(candidate.target?.snapshot.strokes.map(item => item.id)).toEqual(["eq-x", "eq-bar1", "eq-bar2", "eq-n"]);
  }
});

test("geometrically similar targets on both sides require confirmation", () => {
  const candidates = commandCandidates({ ...page, strokes: [
    ...formula("left-", 40, 100), ...block("cue-", 137, 100), ...formula("right-", 209, 100),
  ] });
  expect([...candidates.values()]).toHaveLength(1);
  expect([...candidates.values()][0].target).toBeUndefined();
});
