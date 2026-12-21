import { useEffect, useRef, useState } from "react";
import { snapshotSelection } from "../canvas/grouping";
import { groupSolveSelection } from "../canvas/solveRows";
import type { InkSnapshot } from "../canvas/terminalEquals";
import type { createDraftStore } from "../stores/draftStore";
import type { DraftPage } from "../types/ink";

type JobRef = { taskId: string; pageId: string; regionId: string; revision: number };
type SourceRef = Omit<JobRef, "taskId">;
export type Recognized = {
  latex: string;
  model: string;
  correction?: { applied?: string; alternatives: string[]; needsChoice?: boolean };
};
type RenderedMath = { latex: string; text: string; conditions: string[] };
type Answer = RenderedMath & { kind: "answer"; polynomial?: true; approximation?: { latex: string; text: string } };
type Solution = RenderedMath & {
  kind: "solution"; outcome: "none" | "unique" | "multiple" | "all_real" | "interval" | "infinite";
  variables: string[]; values: string[][];
};
export type GraphPiece = { left: number | null; right: number | null; leftOpen: boolean; rightOpen: boolean };
export type GraphOperator = "add" | "multiply" | "power" | "abs" | "sin" | "cos" | "tan" | "cot" | "log";
export type GraphExpression = number | "x" | [GraphOperator, ...GraphExpression[]];
export type PeriodicCut = { origin: number; step: number };
type GraphShape = { numerator: [number, number, number]; denominator: [number, number, number]; radical: boolean } |
  { expression: GraphExpression; periodicCuts: PeriodicCut[] };
export type GraphResult = RenderedMath & {
  kind: "graph";
  domainLatex: string;
  graph: GraphShape & { pieces: GraphPiece[]; points: [number, number][]; holes: [number, number][] };
};
export type HandwrittenCommand = { action: "solve" | "plot"; text: string; model: string; score: number };
type Reply = Partial<JobRef> & {
  status?: string;
  recognized?: Recognized;
  result?: Answer | Solution | GraphResult;
  command?: HandwrittenCommand;
  error?: { code: string; message: string };
};
export type Calculation =
  | { state: "waiting" }
  | { state: "pending" }
  | { state: "ignored" }
  | { state: "completed"; answer: Answer | Solution | GraphResult; recognized?: Recognized; command?: HandwrittenCommand }
  | { state: "failed"; message: string; recognized?: Recognized; command?: HandwrittenCommand };

export const DEADLINE_MS = 3000;
type Operation =
  | { kind: "selection" | "equals"; snapshot: InkSnapshot }
  | { kind: "solve-ink"; snapshot: InkSnapshot; rows?: string[][] }
  | { kind: "plot-ink"; snapshot: InkSnapshot }
  | { kind: "command"; snapshot: InkSnapshot; target?: { snapshot: InkSnapshot; rows?: string[][] } }
  | { kind: "correction" | "solve-text" | "plot-text"; source: SourceRef; latex: string };
type Solver = { source: SourceRef; mode: "calculate" | "solve" | "plot"; calculation: Calculation | null;
  recognized?: Recognized; input?: string };

function matches(ref: JobRef, response: Reply) {
  return response.taskId === ref.taskId && response.pageId === ref.pageId &&
    response.regionId === ref.regionId && response.revision === ref.revision;
}

export async function requestCalculation(operation: Operation, signal: AbortSignal, deadline: number): Promise<Calculation> {
  const timeout = { state: "failed", message: "本次请求超时，请重新计算。" } as const;
  const remaining = Math.floor(deadline - performance.now());
  if (signal.aborted || remaining < 100) return timeout;
  const { pageId, regionId, revision } = "snapshot" in operation ? operation.snapshot : operation.source;
  const ref: JobRef = { taskId: crypto.randomUUID(), pageId, regionId, revision };
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    void fetch("/api/v1/tasks/" + ref.taskId, { method: "DELETE" }).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const timer = window.setTimeout(cancel, remaining);
  const deadlineMs = Math.min(remaining, DEADLINE_MS);
  const solving = operation.kind === "solve-ink" || operation.kind === "solve-text";
  const path = "snapshot" in operation ? "tasks" : "solve-text";
  const action = solving ? "solve" : operation.kind === "plot-ink" || operation.kind === "plot-text" ? "plot" : "calculate";
  const body = operation.kind === "command" ? {
    ...ref, action: "command", deadlineMs, commandStrokes: operation.snapshot.strokes,
    strokes: operation.target?.snapshot.strokes ?? [], rows: operation.target?.rows,
  } : "snapshot" in operation ? {
    ...ref, strokes: operation.snapshot.strokes, bbox: operation.snapshot.bbox, deadlineMs, action,
    ...(operation.kind === "equals" && { trigger: { type: "equals" } }),
    ...(operation.kind === "solve-ink" && operation.rows && { rows: operation.rows }),
  } : { task: ref, latex: operation.latex, deadlineMs, action };
  try {
    const response = await fetch("/api/v1/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
      body: JSON.stringify(body),
    });
    const data = await response.json() as Reply;
    if (performance.now() >= deadline) return timeout;
    if ((data.taskId !== undefined || response.ok) && !matches(ref, data)) {
      return { state: "failed", message: "本次返回与笔迹版本不匹配，请重新计算。" };
    }
    const expectedAction = operation.kind === "command" ? data.command?.action : action;
    const expected = expectedAction === "plot" ? "graph" : expectedAction === "solve" ? "solution" : "answer";
    if (operation.kind === "equals" && response.ok && data.status === "ignored") return { state: "ignored" };
    if (response.ok && data.status === "completed" && data.result?.kind === expected) {
      return { state: "completed", answer: data.result, recognized: data.recognized, command: data.command };
    }
    return { state: "failed", recognized: data.recognized, command: data.command,
      message: data.error?.message ?? "本地计算服务未能完成请求，请检查服务状态。" };
  } catch {
    return controller.signal.aborted ? timeout :
      { state: "failed", message: "无法连接本地计算服务，请检查后端是否已启动。" };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export function useCalculation(store: ReturnType<typeof createDraftStore>) {
  const active = useRef<AbortController | null>(null);
  const [solver, setSolver] = useState<Solver | null>(null);

  function clear() {
    active.current?.abort();
    active.current = null;
    setSolver(null);
  }

  useEffect(() => {
    const unsubscribe = store.subscribe((state, before) => {
      const pageId = before.doc.activePageId;
      const priorPage = before.doc.pages.find(page => page.id === pageId);
      const currentPage = state.doc.pages.find(page => page.id === pageId);
      if (state.doc.activePageId !== pageId || priorPage?.strokes !== currentPage?.strokes) clear();
    });
    return () => {
      unsubscribe();
      active.current?.abort();
      active.current = null;
    };
  }, [store]);

  async function submit(operation: Operation, receive: (calculation: Calculation) => void) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const budget = operation.kind === "selection" ? 3800 : DEADLINE_MS;
    const result = await requestCalculation(operation, controller.signal, performance.now() + budget);
    if (active.current === controller) {
      active.current = null;
      receive(result);
    }
  }

  function openSolver(page: DraftPage, ids: ReadonlySet<string>, mode: Solver["mode"] = "solve") {
    const snapshot = snapshotSelection(page, ids);
    if (mode === "calculate" && !snapshot) return;
    const source: SourceRef = snapshot ?? { pageId: page.id, regionId: "typed-solve", revision: page.revision };
    clear();
    if (!snapshot) {
      setSolver({ source, mode, calculation: null });
      return;
    }
    const selection = mode === "solve" ? groupSolveSelection(snapshot) : { snapshot };
    if ("error" in selection) {
      setSolver({ source, mode, calculation: { state: "failed", message: selection.error } });
      return;
    }
    setSolver({ source, mode, calculation: { state: "pending" } });
    const operation: Operation = mode === "solve" ? { kind: "solve-ink", ...selection } :
      { kind: mode === "plot" ? "plot-ink" : "selection", snapshot };
    return submit(operation, result => {
      const recognized = "recognized" in result ? result.recognized : undefined;
      setSolver({ source, mode, calculation: result, recognized });
    });
  }

  function solveText(latex: string) {
    if (!solver) return;
    const next: Solver = { ...solver, calculation: { state: "pending" }, input: latex };
    setSolver(next);
    const kind = next.mode === "plot" ? "plot-text" : next.mode === "solve" ? "solve-text" : "correction";
    return submit({ kind, source: next.source, latex },
      result => setSolver({ ...next, calculation: result }));
  }

  return { solver, openSolver, solveText, clear };
}
