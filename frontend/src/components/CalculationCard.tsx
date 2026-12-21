import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { Calculator, CircleAlert, LoaderCircle, MoreHorizontal, X } from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { answerPosition } from "../canvas/terminalEquals";
import { clamp } from "../canvas/geometry";
import type { AutomaticResult } from "../services/automaticCalculation";
import type { Calculation, Recognized } from "../services/calculation";
import type { Bounds, Stroke } from "../types/ink";

const FunctionGraph = lazy(() => import("./FunctionGraph"));

function Formula({ latex, label, handwritten = false }: { latex: string; label?: string; handwritten?: boolean }) {
  const target = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    katex.render(latex, target.current!, {
      output: handwritten ? "mathml" : "htmlAndMathml",
      trust: false, maxSize: 8, maxExpand: 64, throwOnError: false,
    });
  }, [latex, handwritten]);
  return <span ref={target} aria-label={label} />;
}

type Actions = {
  result: AutomaticResult;
  retry: (latex?: string) => void;
  remove: () => void;
};

type SolveActions = {
  mode: "calculate" | "solve" | "plot";
  recognized?: Recognized;
  input?: string;
  submit: (latex: string) => void;
};

function Correction({ form, actions, busy }: { form: SolveActions; actions?: Actions; busy: boolean }) {
  const { mode, input, recognized, submit } = form;
  const correction = recognized?.correction;
  const applied = correction?.applied;
  const raw = recognized?.latex ?? "";
  const current = input ?? applied ?? raw;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? current;
  const choosing = correction?.needsChoice && input === undefined;
  const alternatives = correction?.alternatives.filter(item => choosing || item !== current) ?? [];
  const label = actions || mode === "calculate" ? "更正算式" : mode === "plot" ? "函数算式" : "求解算式";
  const verb = mode === "plot" ? "绘图" : mode === "solve" ? "求解" : "计算";
  const button = !actions && mode === "plot" ? "绘制图像" :
    !actions && mode === "solve" && !recognized ? "求解算式" : "按更正" + verb;
  const choose = (latex: string) => {
    setDraft(null);
    submit(latex);
  };
  return <form className="calculation-correction" onSubmit={event => {
    event.preventDefault();
    if (value.trim() && !busy) choose(value.trim());
  }}>
    {correction && <div className="formula-choices">
      {applied && current === applied &&
        <button type="button" disabled={busy} onClick={() => choose(raw)}>撤销纠正</button>}
      {applied && current !== applied &&
        <button type="button" disabled={busy} onClick={() => choose(applied)}>恢复自动纠正</button>}
      {!applied && !correction.needsChoice && current !== raw &&
        <button type="button" disabled={busy} onClick={() => choose(raw)}>恢复原式</button>}
      {alternatives.map(item =>
        <button type="button" key={item} disabled={busy} onClick={() => choose(item)}>
          {choosing ? "选择" : "改用"} <code>{item}</code>
        </button>)}
    </div>}
    <label>{label}
      {mode === "calculate" || (mode === "plot" && actions) ?
        <input maxLength={512} value={value} onChange={event => setDraft(event.target.value)} /> :
        <textarea value={value} onChange={event => setDraft(event.target.value)}
          maxLength={512} rows={mode === "plot" ? 2 : 3} placeholder={mode === "plot" ? "y=x²" : "x²−5x+6=0"}
          aria-describedby={actions ? undefined : "solve-lines-hint"} />}
    </label>
    {!actions && mode !== "calculate" && <p id="solve-lines-hint">
      {mode === "plot" ? "输入 y=…、f(x)=… 或 g(x)=…。" : "方程组每行写一个等式。"}
    </p>}
    <div>
      <button type="submit" disabled={busy || !value.trim()}>{button}</button>
      {actions && <>
        <button type="button" disabled={busy} onClick={() => actions.retry()}>重试</button>
        <button type="button" onClick={actions.remove}>移除</button>
      </>}
    </div>
  </form>;
}

export default function CalculationCard({ calculation, dismiss, actions, solver }: {
  calculation: Calculation | null; dismiss: () => void; actions?: Actions; solver?: SolveActions;
}) {
  const form: SolveActions | undefined = actions ? {
    mode: actions.result.command?.action ?? "calculate", submit: actions.retry,
    recognized: actions.result.recognized, input: actions.result.correction,
  } : solver;
  const recognized = form?.recognized;
  const applied = recognized?.correction?.applied;
  const busy = calculation?.state === "pending" || calculation?.state === "waiting";
  const label = actions ? (actions.result.command ? "手写指令详情" : "自动计算详情") :
    solver?.mode === "plot" ? "绘图" : solver?.mode === "solve" ? "求解" : "选区计算";
  const answer = calculation?.state === "completed" ? calculation.answer : undefined;
  return (
    <aside className="calculation-card" role="region" aria-label={label}>
      <header>
        <Calculator size={16} />
        <strong>{label}</strong>
        <button type="button" className="icon-button" title="关闭计算结果" aria-label="关闭计算结果" onClick={dismiss}>
          <X size={16} />
        </button>
      </header>
      <div className="calculation-content" aria-live="polite">
        {calculation?.state === "waiting" && <p className="calculation-pending">等待停笔</p>}
        {calculation?.state === "pending" && <p className="calculation-pending"><LoaderCircle size={16} />
          {form?.mode === "plot" ? "正在准备图像" : form?.mode === "solve" ?
            (form.input === undefined ? "正在识别并求解" : "正在求解") :
            form?.input === undefined ? "正在识别并计算" : "正在计算"}</p>}
        {recognized && <div className="recognized-label">识别原式 <code>{recognized.latex || "（空）"}</code></div>}
        {applied && (form?.input === undefined || form.input === applied) &&
          <div className="recognized-label corrected-formula">自动纠正 <code>{applied}</code></div>}
        {form?.input && form.input !== applied && form.input !== recognized?.latex &&
          <div className="recognized-label">当前算式 <code>{form.input}</code></div>}
        {actions?.result.command && <div className="recognized-label">手写指令 <code>{actions.result.command.text}</code></div>}
        {answer && (
          <>
            <div className="calculation-answer" data-testid="calculation-answer"
              data-outcome={answer.kind === "solution" ? answer.outcome : undefined}>
              {answer.kind === "solution" && answer.outcome === "none" ? <span>无实数解</span> :
                answer.kind === "answer" && answer.approximation ?
                  <Formula latex={answer.latex + " " + answer.approximation.latex}
                    label={answer.text + " " + answer.approximation.text} /> :
                  <Formula latex={answer.latex} label={answer.text} />}
            </div>
            {answer.conditions.length > 0 && <ul className="calculation-domain" aria-label="定义域条件">
              {answer.conditions.map(condition => <li key={condition}><Formula latex={condition} /></li>)}
            </ul>}
            {answer.kind === "graph" && <div className="graph-domain">
              <span>定义域 </span><Formula latex={answer.domainLatex} />
            </div>}
            {answer.kind === "graph" && !actions && <Suspense fallback={<p>正在加载图像</p>}>
              <FunctionGraph result={answer} />
            </Suspense>}
          </>
        )}
        {calculation?.state === "failed" && <p className="calculation-error">{calculation.message}</p>}
        {form && <Correction form={form} actions={actions} busy={busy} />}
      </div>
    </aside>
  );
}

type Size = Pick<Bounds, "width" | "height">;

function answerFontSize(strokes: readonly Stroke[], fallback: Bounds) {
  const heights = strokes.filter(({ bbox, width }) => bbox.height > width * 2.5)
    .map(({ bbox }) => bbox.height).sort((a, b) => a - b);
  return clamp((heights[Math.floor((heights.length - 1) * .65)] ?? fallback.height) * 1.15, 12, 76);
}

export function AutomaticResults({ results, strokes, visible, open, remove }: {
  results: readonly AutomaticResult[]; strokes: readonly Stroke[]; visible: Bounds;
  open: (id: string) => void; remove: (id: string) => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<ReadonlyMap<string, Size>>(new Map());
  useLayoutEffect(() => {
    const elements = [...layer.current!.querySelectorAll<HTMLElement>("[data-result-id]")];
    function measure() {
      const next = new Map(elements.map(element => [element.dataset.resultId!, {
        width: element.offsetWidth, height: element.offsetHeight,
      }]));
      setSizes(previous => previous.size === next.size && [...next].every(([id, size]) => {
        const before = previous.get(id);
        return before?.width === size.width && before.height === size.height;
      }) ? previous : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of elements) observer.observe(element);
    return () => observer.disconnect();
  }, [results]);

  const occupied: Bounds[] = strokes.map(stroke => stroke.bbox);
  return <div className="automatic-results" ref={layer}>{results.map(({ id, candidate, calculation, recognized, correction }) => {
    const answer = calculation.state === "completed" ? calculation.answer : undefined;
    const anchor = candidate.kind === "command" ? candidate.anchor : candidate.equals;
    const placement = candidate.kind === "command" ? "below-right" : "right";
    if (answer?.kind === "graph") {
      const size = { width: Math.min(340, Math.max(190, visible.width - 22)),
        height: Math.min(260, Math.max(175, visible.height - 22)) };
      const position = answerPosition(anchor, size, occupied, visible, placement);
      occupied.push(position);
      return <Suspense key={id} fallback={null}>
        <FunctionGraph result={answer} position={position} details={() => open(id)} remove={() => remove(id)} />
      </Suspense>;
    }
    const label = candidate.kind === "command" ? "手写指令详情" :
      answer ? "计算详情 " + answer.text : calculation.state === "failed" ? "查看计算问题" : "查看计算进度";
    const display = answer?.kind === "answer" ? answer.approximation ?? answer : answer;
    const choosing = calculation.state === "failed" && recognized?.correction?.needsChoice && correction === undefined;
    const formula = candidate.kind === "command" ? candidate.target?.snapshot ?? candidate.snapshot : candidate.snapshot;
    const fontSize = answerFontSize(formula.strokes, anchor);
    const maxWidth = Math.max(70, Math.min(visible.width - 12, fontSize * 26));
    const size = sizes.get(id) ?? { width: Math.min(maxWidth, fontSize * 3), height: fontSize * 1.6 };
    const position = answerPosition(anchor, size, occupied, visible, placement);
    occupied.push(position);
    return <div className="ink-result" data-testid={candidate.kind === "command" ? "command-result" : "automatic-result"}
      data-state={calculation.state} data-result-id={id} key={id}
      style={{ left: position.x, top: position.y, fontSize, maxWidth }}>
      <span className={answer ? "ink-result-value ink-result-handwriting" : "ink-result-value"} aria-live="polite">
        {answer?.kind === "solution" && answer.outcome === "none" ? <span>无实数解</span> :
          display ? <Formula latex={display.latex} label={display.text} handwritten /> :
          choosing ? <button className="ink-choice" type="button" data-ink-control aria-label="选择识别算式"
            title="选择识别算式" onClick={() => open(id)}>?</button> :
          calculation.state === "failed" ? <CircleAlert size={15} aria-label={calculation.message} /> :
          calculation.state === "pending" ? <LoaderCircle size={14} aria-label="正在计算" /> : <span aria-label="等待停笔">…</span>}
      </span>
      <button className="ink-result-details" type="button" data-ink-control aria-label={label}
        title={label} onClick={() => open(id)}><MoreHorizontal size={15} /></button>
      <button className="ink-result-details" type="button" data-ink-control aria-label="移除结果"
        title="移除结果" onClick={() => remove(id)}><X size={15} /></button>
    </div>;
  })}</div>;
}
