import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { equals, jie, tu, two, warpedCommand, x, y } from "../tests/commandInk.ts";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(root, ".benchmark/phase6");
const samples = [];
for (const [expected, shape] of [["solve", jie], ["plot", tu]]) {
  for (const shear of [-.65, -.45, -.25, 0, .25, .45, .65]) {
    for (const stretch of [.7, 1, 1.25]) {
      for (const punctuated of [false, true]) {
        samples.push({ expected, shear, stretch, punctuated, shape: warpedCommand(shape, shear, stretch, punctuated) });
      }
    }
  }
}
const move = (shape, dx, dy) => shape.map(stroke => stroke.map(([x, y]) => [x + dx, y + dy]));
const square = [tu[0], tu[1], tu[7]];
for (const [name, shape] of Object.entries({ square, crossed: [...square, ...move(x, 9, 5)],
  formula: [...x, ...move(equals, 26, 0), ...move(two, 56, 0)], slashes: [...square, ...move(y, 10, 5)] })) {
  samples.push({ expected: null, name, shape });
}

const input = samples.map(({ shape }) => JSON.stringify(shape.map(stroke => ({ width: 2.5,
  points: stroke.map(([x, y]) => ({ x, y, pressure: 1 })),
})))).join("\n") + "\n";
const worker = spawnSync(resolve(root, ".venv-paddle/Scripts/python.exe"), ["-m", "backend.worker_main", "command"], {
  cwd: root, input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], timeout: 120_000,
});
assert.equal(worker.status, 0, worker.error?.message);
const [{ ready }, ...replies] = worker.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
assert(ready);
assert.equal(replies.length, samples.length);
const rows = samples.map(({ shape, ...sample }, i) => {
  const value = replies[i].value;
  const previous = value.score >= .8 ? value.action : null;
  return { ...sample, previous, ...value };
});
const positive = rows.filter(row => row.expected !== null);
const negative = rows.filter(row => row.expected === null);
const summary = { samples: positive.length, previous: positive.filter(row => row.expected === row.previous).length,
  updated: positive.filter(row => row.expected === row.action).length, negatives: negative.length,
  falseTriggers: rows.filter(row => row.action && row.expected !== row.action).length };
await mkdir(out, { recursive: true });
await writeFile(resolve(out, "command-tolerance.json"), JSON.stringify({ ready, summary, rows }, null, 2) + "\n");
console.log(summary);
assert(summary.updated > summary.previous);
assert.equal(summary.falseTriggers, 0);
