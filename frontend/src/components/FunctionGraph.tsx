import { useLayoutEffect, useRef, useState } from "react";
import { GripHorizontal, MoreHorizontal, X } from "lucide-react";
import JXG from "jsxgraph";
import type { GraphExpression, GraphOperator, GraphPiece, GraphResult, PeriodicCut } from "../services/calculation";
import type { Bounds, XY } from "../types/ink";

// Graphs receive numeric data and callbacks only. Disable JSXGraph's optional compiler.
JXG.Options.jc.compile = false;

function range(piece: GraphPiece, left: number, right: number) {
  const lower = Math.max(left, piece.left ?? left);
  const upper = Math.min(right, piece.right ?? right);
  if (upper <= lower) return [left, left];
  const inset = (upper - lower) * 0.000001;
  return [lower + (piece.leftOpen && lower === piece.left ? inset : 0),
    upper - (piece.rightOpen && upper === piece.right ? inset : 0)];
}

function contains(piece: GraphPiece, x: number) {
  return (piece.left === null || (piece.leftOpen ? x > piece.left : x >= piece.left)) &&
    (piece.right === null || (piece.rightOpen ? x < piece.right : x <= piece.right));
}

const operators: Record<GraphOperator, (args: number[]) => number> = {
  add: args => args.reduce((sum, value) => sum + value, 0),
  multiply: args => args.reduce((product, value) => product * value, 1),
  power: ([base, exponent]) => Math.pow(base, exponent),
  abs: ([value]) => Math.abs(value),
  sin: ([value]) => Math.sin(value),
  cos: ([value]) => Math.cos(value),
  tan: ([value]) => Math.tan(value),
  cot: ([value]) => 1 / Math.tan(value),
  log: ([value]) => Math.log(value),
};

function graphFunction(expression: GraphExpression): (x: number) => number {
  if (typeof expression === "number") return () => expression;
  if (expression === "x") return x => x;
  const [operation, ...args] = expression;
  const terms = args.map(graphFunction);
  return x => operators[operation](terms.map(term => term(x)));
}

function visibleCuts(periodic: readonly PeriodicCut[], left: number, right: number): number[] | null {
  const cuts: number[] = [];
  for (const { origin, step } of periodic) {
    const first = Math.ceil((left - origin) / step);
    const last = Math.floor((right - origin) / step);
    if (![first, last].every(Number.isSafeInteger) || cuts.length + last - first + 1 > 256) return null;
    for (let index = first; index <= last; index++) cuts.push(origin + index * step);
  }
  return [...new Set(cuts)].sort((a, b) => a - b);
}

export default function FunctionGraph({ result, position, details, remove }: {
  result: GraphResult; position?: Bounds; details?: () => void; remove?: () => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; scale: number; offset: XY } | null>(null);
  const [offset, setOffset] = useState<XY>({ x: 0, y: 0 });
  const data = result.graph;

  useLayoutEffect(() => {
    const element = target.current!;
    const endpoints = [...data.points.map(point => point[0]), ...data.pieces.flatMap(piece =>
      [piece.left, piece.right].filter((value): value is number => value !== null))];
    const center = endpoints.length && !data.pieces.some(piece => contains(piece, 0))
      ? endpoints.reduce((best, value) => Math.abs(value) < Math.abs(best) ? value : best) : 0;
    const board = JXG.JSXGraph.initBoard(element, {
      boundingbox: [center - 6, 4, center + 6, -4], axis: true, grid: true, keepaspectratio: true,
      showCopyright: false, showNavigation: true, showFullscreen: false,
      zoom: { wheel: true, needShift: false }, pan: { enabled: true, needShift: false },
    });
    const appearance = { strokeColor: "#246758", strokeWidth: 2.25, fixed: true, highlight: false };
    board.suspendUpdate();
    if ("expression" in data) {
      const evaluate = graphFunction(data.expression);
      const curve: JXG.Curve = board.create("curve", [[], []], appearance);
      curve.updateDataArray = function () {
        this.dataX = [];
        this.dataY = [];
        const [left, top, right, bottom] = board.getBoundingBox();
        const cuts = visibleCuts(data.periodicCuts, left, right);
        if (cuts === null) return;
        const margin = 4 * (top - bottom);
        for (const piece of data.pieces) {
          const [lower, upper] = range(piece, left, right);
          const boundaries = [lower, ...cuts.filter(cut => cut > lower && cut < upper), upper];
          for (let index = 1; index < boundaries.length; index++) {
            const start = boundaries[index - 1];
            const end = boundaries[index];
            if (end <= start) continue;
            const inset = (end - start) * 0.000001;
            const from = index > 1 || cuts.includes(start) ? start + inset : start;
            const to = index < boundaries.length - 1 || cuts.includes(end) ? end - inset : end;
            const steps = Math.max(4, Math.ceil(640 * (end - start) / (right - left)));
            if (this.dataX.length) {
              this.dataX.push(NaN);
              this.dataY.push(NaN);
            }
            for (let step = 0; step <= steps; step++) {
              const x = from + (to - from) * step / steps;
              const y = evaluate(x);
              this.dataX.push(x);
              this.dataY.push(Number.isFinite(y) ? Math.max(bottom - margin, Math.min(top + margin, y)) : NaN);
            }
          }
        }
      };
    } else {
      const [n0, n1, n2] = data.numerator;
      const [d0, d1, d2] = data.denominator;
      for (const piece of data.pieces) {
        const visible = () => {
          const [left, , right] = board.getBoundingBox();
          return range(piece, left, right);
        };
        board.create("functiongraph", [
          (x: number) => {
            if (!contains(piece, x)) return NaN;
            const y = (n0 + x * (n1 + x * n2)) / (d0 + x * (d1 + x * d2));
            return data.radical ? Math.sqrt(y) : y;
          }, () => visible()[0], () => visible()[1],
        ], appearance);
      }
    }
    for (const [points, color] of [[data.points, "#246758"], [data.holes, "#fffefa"]] as const) {
      for (const point of points) {
        board.create("point", point, { withLabel: false, fixed: true, highlight: false, size: 3,
          strokeColor: "#246758", strokeWidth: 2, fillColor: color });
      }
    }
    board.unsuspendUpdate();
    const observer = new ResizeObserver(([entry]) => {
      board.resizeContainer(entry.contentRect.width, entry.contentRect.height, true);
    });
    observer.observe(element);
    return () => { observer.disconnect(); JXG.JSXGraph.freeBoard(board); };
  }, [data]);

  return <section ref={frame} className={"function-graph" + (position ? " function-graph--paper" : "")}
    data-testid="function-graph" data-domain-pieces={data.pieces.length}
    aria-label={"函数图像 " + result.text} data-ink-control
    style={position ? { left: position.x + offset.x, top: position.y + offset.y,
      width: position.width, height: position.height } : undefined}>
    {position && <div className="function-graph-toolbar"
      onPointerDown={event => {
        if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
        const element = frame.current!;
        drag.current = { x: event.clientX, y: event.clientY, offset,
          scale: element.getBoundingClientRect().width / element.offsetWidth };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
          setOffset({ x: start.offset.x + (event.clientX - start.x) / start.scale,
            y: start.offset.y + (event.clientY - start.y) / start.scale });
        }
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <GripHorizontal size={14} aria-hidden="true" /><span>{result.text}</span>
      <button className="ink-result-details" type="button" aria-label="图像详情" onClick={details}><MoreHorizontal size={15} /></button>
      <button className="ink-result-details" type="button" aria-label="移除图像" title="移除图像"
        onClick={remove}><X size={15} /></button>
    </div>}
    <div ref={target} className="function-graph-board" />
  </section>;
}
