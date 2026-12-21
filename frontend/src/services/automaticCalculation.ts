import { useEffect, useMemo, useSyncExternalStore } from "react";
import { commandCandidates } from "../canvas/commandCandidates";
import type { CommandCandidate } from "../canvas/commandCandidates";
import { overlaps } from "../canvas/geometry";
import { sameInk, terminalCandidates } from "../canvas/terminalEquals";
import type { EqualsCandidate } from "../canvas/terminalEquals";
import type { createDraftStore } from "../stores/draftStore";
import type { Bounds, DraftPage } from "../types/ink";
import { DEADLINE_MS, requestCalculation } from "./calculation";
import type { Calculation, HandwrittenCommand, Recognized } from "./calculation";

const QUIET_MS = 400;
const POLYNOMIAL_QUIET_MS = 2000;
const EMPTY: readonly AutomaticResult[] = [];
type Candidate = EqualsCandidate | CommandCandidate;

export type AutomaticResult = {
  id: string;
  candidate: Candidate;
  calculation: Calculation;
  recognized?: Recognized;
  correction?: string;
  command?: HandwrittenCommand;
};

type Entry = AutomaticResult & { startedAt: number; readyAt: number; deadline: number;
  visible: boolean; revealTimer?: number };
type Active = { id: string; controller: AbortController };
const TIMEOUT = { state: "failed", message: "本次请求超时，请重新计算。" } as const;

function pageCandidates(page: DraftPage) {
  const equals = terminalCandidates(page);
  const formulaInk = new Set([...equals.values()].flatMap(item => item.snapshot.strokes));
  const commands = [...commandCandidates(page)].filter(([, cue]) =>
    cue.snapshot.strokes.every(stroke => !formulaInk.has(stroke)));
  return new Map<string, Candidate>([...equals, ...commands]);
}

function unchanged(first: Candidate, second: Candidate) {
  if (first.kind !== second.kind || !sameInk(first, second)) return false;
  if (first.kind !== "command" || second.kind !== "command") return true;
  if (!first.target || !second.target) return first.target === second.target;
  return sameInk(first.target, second.target);
}

function createAutomaticSession(store: ReturnType<typeof createDraftStore>) {
  const entries = new Map<string, Entry>();
  const held = new Set<string>();
  const listeners = new Set<() => void>();
  let known = new Map<string, Candidate>();
  let published = EMPTY;
  let enabled = true;
  let active: Active | undefined;
  let timer: number | undefined;

  const currentPage = () => {
    const { doc } = store.getState();
    return doc.pages.find(page => page.id === doc.activePageId)!;
  };

  function publish() {
    published = [...entries.values()].filter(entry => entry.visible);
    for (const notify of listeners) notify();
  }

  function drop(id: string) {
    if (active?.id === id) {
      active.controller.abort();
      active = undefined;
    }
    window.clearTimeout(entries.get(id)?.revealTimer);
    entries.delete(id);
  }

  function queue(id: string, candidate: Candidate, delay: number,
                 previous?: AutomaticResult, correction?: string) {
    const now = performance.now();
    drop(id);
    entries.set(id, { id, candidate, calculation: { state: "waiting" }, startedAt: now, readyAt: now + delay,
      visible: previous !== undefined,
      deadline: now + DEADLINE_MS, recognized: previous?.recognized, command: previous?.command, correction });
  }

  function schedule() {
    window.clearTimeout(timer);
    const now = performance.now();
    const waiting: Entry[] = [];
    let expired = false;
    for (const entry of entries.values()) {
      if (entry.calculation.state !== "waiting") continue;
      if (entry.deadline <= now) {
        entries.set(entry.id, { ...entry, calculation: TIMEOUT,
          visible: entry.candidate.kind === "equals" || entry.visible });
        expired = true;
      } else {
        waiting.push(entry);
      }
    }
    if (expired) publish();
    if (!waiting.length) return;
    if (active) {
      timer = window.setTimeout(schedule, Math.ceil(Math.min(...waiting.map(entry => entry.deadline)) - now));
      return;
    }
    const next = waiting.filter(entry => entry.readyAt <= now)
      .reduce<Entry | undefined>((latest, entry) => !latest || entry.readyAt > latest.readyAt ? entry : latest, undefined);
    if (!next) {
      timer = window.setTimeout(schedule, Math.ceil(Math.min(...waiting.map(entry => entry.readyAt)) - now));
      return;
    }
    const task = { id: next.id, controller: new AbortController() };
    active = task;
    entries.set(next.id, { ...next, calculation: { state: "pending" } });
    publish();
    const snapshot = next.candidate.snapshot;
    const operation = next.correction !== undefined ? {
      kind: next.command?.action === "plot" ? "plot-text" : next.command ? "solve-text" : "correction",
      latex: next.correction, source: snapshot,
    } as const : next.candidate.kind === "command" ?
      { kind: "command", snapshot, target: next.candidate.target } as const : { kind: "equals", snapshot } as const;
    void requestCalculation(operation, task.controller.signal, next.deadline)
      .then(calculation => {
        if (active !== task) return;
        active = undefined;
        if (calculation.state === "ignored") {
          drop(next.id);
        } else {
          const recognized = "recognized" in calculation ? calculation.recognized : undefined;
          const command = ("command" in calculation ? calculation.command : undefined) ?? next.command;
          const polynomial = calculation.state === "completed" && calculation.answer.kind === "answer" &&
            calculation.answer.polynomial;
          const wait = polynomial && !next.visible ? next.startedAt + POLYNOMIAL_QUIET_MS - performance.now() : 0;
          const entry: Entry = { ...next, calculation, recognized: recognized ?? next.recognized, command,
            visible: wait <= 0 && (next.candidate.kind === "equals" || Boolean(command)) };
          entries.set(next.id, entry);
          if (wait > 0) entry.revealTimer = window.setTimeout(() => {
            entry.visible = true;
            publish();
          }, Math.ceil(wait));
        }
        publish();
        schedule();
      });
    schedule();
  }

  function reset() {
    window.clearTimeout(timer);
    active?.controller.abort();
    active = undefined;
    held.clear();
    for (const id of entries.keys()) drop(id);
    known = enabled ? pageCandidates(currentPage()) : new Map();
    publish();
  }

  return {
    start() {
      reset();
      const unsubscribe = store.subscribe((state, prior) => {
        const id = state.doc.activePageId;
        if (id !== prior.doc.activePageId) {
          reset();
          return;
        }
        const page = currentPage();
        if (!enabled || page.strokes === prior.doc.pages.find(item => item.id === id)?.strokes) return;
        const next = pageCandidates(page);
        for (const [key, entry] of entries) {
          const candidate = next.get(key);
          if (!candidate || !unchanged(entry.candidate, candidate)) drop(key);
        }
        for (const [key, candidate] of next) {
          const previous = known.get(key);
          if (!held.has(key) && (!previous || !unchanged(previous, candidate))) queue(key, candidate, QUIET_MS);
        }
        known = next;
        publish();
        schedule();
      });
      return () => { unsubscribe(); reset(); };
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    results: () => published,
    reset,
    setEnabled(value: boolean) {
      enabled = value;
      reset();
    },
    hold(area: Bounds) {
      let changed = false;
      for (const [id, entry] of entries) {
        if (!overlaps(area, entry.candidate.guard)) continue;
        held.add(id);
        drop(id);
        changed = true;
      }
      if (changed) {
        publish();
        schedule();
      }
    },
    release() {
      if (!held.size) return;
      for (const id of held) {
        const candidate = known.get(id);
        if (candidate) queue(id, candidate, QUIET_MS);
      }
      held.clear();
      publish();
      schedule();
    },
    retry(id: string, correction?: string) {
      const entry = entries.get(id);
      if (!entry) return;
      queue(id, entry.candidate, 0, entry, correction ?? entry.correction);
      schedule();
    },
    remove(id: string) {
      drop(id);
      publish();
      schedule();
    },
  };
}

export function useAutomaticCalculation(store: ReturnType<typeof createDraftStore>) {
  const session = useMemo(() => createAutomaticSession(store), [store]);
  useEffect(session.start, [session]);
  const results = useSyncExternalStore(session.subscribe, session.results);
  return { ...session, results };
}
