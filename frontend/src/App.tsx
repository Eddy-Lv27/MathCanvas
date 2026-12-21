import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Calculator, Check, ChevronDown, Download, File, FileUp, FolderOpen, HardDrive, Minus, NotebookPen, PanelLeft,
  Plus, Redo2, RotateCcw, Save, Undo2, X,
} from "lucide-react";
import { useStore } from "zustand";
import { InkCanvas } from "./canvas/InkCanvas";
import { MAX_SCALE, MIN_SCALE, StrokeIndex, zoomAt } from "./canvas/geometry";
import { groupPage } from "./canvas/grouping";
import { Toolbar } from "./components/Toolbar";
import { useAutomaticCalculation } from "./services/automaticCalculation";
import type { AutomaticResult } from "./services/automaticCalculation";
import { useCalculation } from "./services/calculation";
import { DEFAULT_VIEW, downloadDraft, DRAFT_KEY, MAX_DRAFT_BYTES, MAX_PAGES, newDocument, parseDraft } from "./services/drafts";
import { createDraftStore } from "./stores/draftStore";
import type { Tool } from "./types/ink";

const CalculationCard = lazy(() => import("./components/CalculationCard"));
const AutomaticResults = lazy(() => import("./components/CalculationCard")
  .then(module => ({ default: module.AutomaticResults })));

function restoreNotebook() {
  try {
    const stored = localStorage.getItem(DRAFT_KEY);
    if (stored !== null) return { doc: parseDraft(stored), status: "saved", message: "" } as const;
  } catch {
    return {
      doc: newDocument(), status: "error",
      message: "无法恢复本地草稿。可从「文件」打开已导出的草稿。",
    } as const;
  }
  return { doc: newDocument(), status: "local", message: "" } as const;
}

export default function App() {
  const [initial] = useState(restoreNotebook);
  const [store] = useState(() => createDraftStore(initial.doc));
  const doc = useStore(store, state => state.doc);
  const history = useStore(store, state => state.histories[state.doc.activePageId]);
  const actions = store.getState();
  const page = doc.pages.find(item => item.id === doc.activePageId)!;
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState("#23342d");
  const [width, setWidth] = useState(2.5);
  const [showRegions, setShowRegions] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "local" | "pending" | "error">(initial.status);
  const [notice, setNotice] = useState<string>(initial.message);
  const [selection, setSelection] = useState<{ pageId: string; ids: ReadonlySet<string> }>({ pageId: "", ids: new Set() });
  const calculation = useCalculation(store);
  const automatic = useAutomaticCalculation(store);
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [selectedResult, setSelectedResult] = useState<AutomaticResult["candidate"] | null>(null);
  const [opening, setOpening] = useState(false);
  const [documentVersion, setDocumentVersion] = useState(0);
  const filing = useRef<HTMLDetailsElement>(null);
  const fileField = useRef<HTMLInputElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | null>(null);
  const index = useMemo(() => new StrokeIndex(page.strokes), [page.strokes]);
  const regions = useMemo(() => groupPage(page, index), [page.id, page.revision, index]);
  const selectedCount = selection.pageId === page.id ? selection.ids.size : 0;
  const detail = automatic.results.find(result => result.candidate === selectedResult);

  function save(silent = false) {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(store.getState().doc));
      if (!silent) setSaveStatus("saved");
    } catch {
      if (!silent) {
        setSaveStatus("error");
        setNotice("本地保存失败。请用「导出草稿」保留当前笔迹。");
      }
    }
  }

  useEffect(() => {
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.doc === previous.doc) return;
      if (state.doc.activePageId !== previous.doc.activePageId) {
        setSelection({ pageId: state.doc.activePageId, ids: new Set() });
      }
      setSaveStatus("pending");
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => save(), 450);
    });
    function flush() {
      if (saveTimer.current !== null) save(true);
    }
    window.addEventListener("pagehide", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [store]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const editing = event.target instanceof HTMLElement && !!event.target.closest("input, textarea, select, [contenteditable]");
      if (event.key === "Escape" && filing.current) filing.current.open = false;
      if (command && key === "s") {
        event.preventDefault();
        titleField.current?.blur();
        save();
      } else if (!editing && command && (key === "z" || key === "y")) {
        event.preventDefault();
        actions.step(key === "y" || event.shiftKey ? "redo" : "undo");
      } else if (!editing && !command && !event.altKey) {
        const shortcuts: Partial<Record<string, Tool>> = { b: "pen", e: "eraser", v: "lasso", h: "hand" };
        if (shortcuts[key]) setTool(shortcuts[key]);
      }
    }
    function closeMenu(event: PointerEvent) {
      if (filing.current?.open && event.target instanceof Node && !filing.current.contains(event.target)) filing.current.open = false;
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", closeMenu);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", closeMenu);
    };
  }, [store]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function importFile(file?: File) {
    if (!file || opening) return;
    setOpening(true);
    try {
      if (file.size > MAX_DRAFT_BYTES) throw new Error("文件太大，无法打开。");
      const imported = parseDraft(await file.text());
      if (store.getState().doc.pages.some(item => item.strokes.length) &&
          !window.confirm("打开此文件会替换当前草稿本。继续？")) return;
      actions.replaceDocument(imported);
      automatic.reset();
      setSelectedResult(null);
      setSelection({ pageId: "", ids: new Set() });
      calculation.clear();
      setDocumentVersion(number => number + 1);
      save();
      setNotice("草稿已打开。");
    } catch (error) {
      setNotice(error instanceof SyntaxError ? "文件不是有效的草稿 JSON。" :
        error instanceof Error ? error.message : "无法打开草稿。");
    } finally {
      setOpening(false);
    }
  }

  function zoom(factor: number) {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect) return;
    const viewport = page.viewport;
    actions.setView(page.id, zoomAt(viewport, { x: rect.width / 2, y: rect.height / 2 }, viewport.scale * factor));
  }

  const saveLabel = saveStatus === "saved" ? "已保存" : saveStatus === "pending" ? "待保存" :
    saveStatus === "error" ? "本地保存异常" : "仅本地";

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand"><span className="brand-mark"><NotebookPen size={20} strokeWidth={1.8} /></span>
          <span className="brand-name">MathCanvas</span>
        </div>
        <div className="header-rule" />
        <button type="button" className="icon-button drawer-toggle" aria-controls="draft-pages" aria-label="草稿页"
          aria-expanded={drawer} title="草稿页" onClick={() => setDrawer(!drawer)}><PanelLeft size={18} /></button>
        <div className="document-title">
          <input ref={titleField} key={page.id + ":" + documentVersion} defaultValue={page.title} maxLength={80}
            aria-label="草稿名称" title="点击重命名草稿"
            onBlur={event => {
              actions.rename(page.id, event.currentTarget.value);
              event.currentTarget.value = store.getState().doc.pages.find(item => item.id === page.id)?.title ?? page.title;
            }}
            onKeyDown={event => {
              if (event.key === "Escape") event.currentTarget.value = page.title;
              if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
            }} />
        </div>
        <div className="header-actions">
          <div className="history-actions" role="group" aria-label="编辑历史">
            <button className="icon-button" type="button" aria-label="撤销" title="撤销 (Ctrl+Z)"
              disabled={!history?.undo.length} onClick={() => actions.step("undo")}><Undo2 size={18} /></button>
            <button className="icon-button" type="button" aria-label="重做" title="重做 (Ctrl+Y)"
              disabled={!history?.redo.length} onClick={() => actions.step("redo")}><Redo2 size={18} /></button>
          </div>
          <div className="header-rule action-rule" />
          <button className="save-button" type="button" onClick={() => save()} title="保存 (Ctrl+S)" aria-label="保存">
            <Save size={16} /><span>保存</span>
          </button>
          <details className="file-menu" ref={filing}>
            <summary className="icon-button" aria-label="文件" title="文件"><FolderOpen size={18} /><ChevronDown className="file-caret" size={12} /></summary>
            <div className="dropdown">
              <button type="button" onClick={() => {
                filing.current!.open = false;
                fileField.current?.click();
              }}><FileUp size={16} />打开草稿</button>
              <button type="button" onClick={() => {
                filing.current!.open = false;
                downloadDraft(store.getState().doc);
              }}><Download size={16} />导出草稿</button>
            </div>
          </details>
          <input ref={fileField} className="visually-hidden" type="file" accept=".json,application/json" tabIndex={-1}
            aria-label="选择草稿文件" onChange={event => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void importFile(selected);
            }} />
        </div>
      </header>
      <Toolbar tool={tool} color={color} width={width} paper={page.paper} showRegions={showRegions}
        onTool={setTool} onColor={value => { setColor(value); setTool("pen"); }}
        onWidth={value => { setWidth(value); setTool("pen"); }} onPaper={value => actions.setPaper(page.id, value)}
        onRegions={() => setShowRegions(!showRegions)} />
      <main className={"workspace" + (drawer ? " workspace--drawer" : "")}>
        {drawer && (
          <aside className="page-drawer" id="draft-pages" aria-label="草稿页列表">
            <div className="drawer-heading">
              <span>草稿页</span>
              <button type="button" className="icon-button" title="新建草稿页" aria-label="新建草稿页"
                disabled={doc.pages.length >= MAX_PAGES} onClick={actions.addPage}><Plus size={18} /></button>
            </div>
            <nav aria-label="草稿页">
              {doc.pages.map(item => (
                <div className="page-row" key={item.id} data-active={item.id === page.id}>
                  <button type="button" className="page-link" onClick={() => actions.switchPage(item.id)}
                    aria-current={item.id === page.id ? "page" : undefined} title={item.title}><File size={16} /><span>{item.title}</span></button>
                  {doc.pages.length > 1 && (
                    <button type="button" className="icon-button delete-page" aria-label={"删除 " + item.title}
                      title="删除草稿页" onClick={() => {
                        if (!item.strokes.length || window.confirm("删除此草稿页？此操作无法撤销。")) actions.deletePage(item.id);
                      }}><X size={14} /></button>
                  )}
                </div>
              ))}
            </nav>
          </aside>
        )}
        <div className="workspace-paper">
          <div className="paper-frame" ref={frame}>
            <InkCanvas key={page.id + ":" + documentVersion} page={page} regions={regions} index={index}
              tool={tool} width={width} color={color} showRegions={showRegions}
              onStroke={stroke => {
                if (!actions.addStroke(stroke)) setNotice("草稿已达到笔迹容量上限。可导出并保留现有内容。");
              }}
              onErase={actions.erase} onMove={actions.move} onView={actions.setView}
              onInkTouch={automatic.hold} onInkEnd={automatic.release}
              onSelection={ids => {
                if (selection.pageId === page.id && selection.ids.size === ids.size &&
                    [...ids].every(id => selection.ids.has(id))) return;
                setSelection({ pageId: page.id, ids });
                calculation.clear();
              }}
              renderResults={visible => automatic.results.length > 0 && <Suspense fallback={null}>
                <AutomaticResults results={automatic.results} strokes={page.strokes} visible={visible} open={id => {
                  calculation.clear();
                  setSelectedResult(automatic.results.find(result => result.id === id)?.candidate ?? null);
                }} remove={id => {
                  automatic.remove(id);
                  if (detail?.id === id) setSelectedResult(null);
                }} />
              </Suspense>} />
          </div>
          {(detail || calculation.solver) && (
            <Suspense fallback={null}>
              {detail ? <CalculationCard key={detail.id} calculation={detail.calculation}
                dismiss={() => setSelectedResult(null)} actions={{
                  result: detail,
                  retry: latex => automatic.retry(detail.id, latex),
                  remove: () => { automatic.remove(detail.id); setSelectedResult(null); },
                }} /> : calculation.solver &&
                <CalculationCard key={calculation.solver.mode + calculation.solver.source.regionId} calculation={calculation.solver.calculation}
                  dismiss={calculation.clear} solver={{
                    mode: calculation.solver.mode, recognized: calculation.solver.recognized, input: calculation.solver.input,
                    submit: latex => void calculation.solveText(latex),
                  }} />}
            </Suspense>
          )}
          {notice && <div className="notice" role="status">{notice}</div>}
        </div>
      </main>
      <footer className="status-bar">
        <div className="document-status">
          <span className="save-status" role="status" data-status={saveStatus}>
            {saveStatus === "saved" ? <Check size={14} /> : <HardDrive size={14} />}{saveLabel}
          </span>
          <span className="status-divider" />
          <span>{page.strokes.length} 笔</span>
          <span>{regions.length} 组</span>
          {selectedCount > 0 && <span className="selection-status">已选 {selectedCount} 笔</span>}
          <button type="button" className="calculate-button auto-toggle" aria-pressed={autoEnabled}
            title={autoEnabled ? "关闭等号与手写指令自动识别" : "启用等号与手写指令自动识别"} onClick={() => {
              automatic.setEnabled(!autoEnabled);
              setAutoEnabled(!autoEnabled);
              setSelectedResult(null);
            }}>自动计算</button>
          {tool === "lasso" && <button type="button" className="calculate-button" aria-label="计算选区"
            title={selectedCount ? "计算选区" : "先圈选要计算的表达式"}
            disabled={!selectedCount || calculation.solver?.calculation?.state === "pending"}
            onClick={() => { setSelectedResult(null); void calculation.openSolver(page, selection.ids, "calculate"); }}>
            <Calculator size={14} /><span>计算选区</span></button>}
          <button type="button" className="calculate-button" aria-label={selectedCount ? "求解选区" : "输入求解"}
            title={selectedCount ? "求解选区" : "输入方程、方程组或不等式"}
            disabled={calculation.solver?.calculation?.state === "pending"}
            onClick={() => {
              setSelectedResult(null);
              void calculation.openSolver(page, selectedCount ? selection.ids : new Set());
            }}>求解</button>
          <button type="button" className="calculate-button" aria-label={selectedCount ? "绘制选区图像" : "输入函数绘图"}
            title={selectedCount ? "绘制选区图像" : "输入函数绘图"}
            disabled={calculation.solver?.calculation?.state === "pending"}
            onClick={() => {
              setSelectedResult(null);
              void calculation.openSolver(page, selectedCount ? selection.ids : new Set(), "plot");
            }}>绘图</button>
        </div>
        <div className="zoom-controls" role="group" aria-label="视图缩放">
          <button type="button" className="icon-button" title="缩小" aria-label="缩小" onClick={() => zoom(0.8)}
            disabled={page.viewport.scale <= MIN_SCALE}><Minus size={16} /></button>
          <span className="zoom-value" aria-label="缩放比例">{Math.round(page.viewport.scale * 100)}%</span>
          <button type="button" className="icon-button" title="放大" aria-label="放大" onClick={() => zoom(1.25)}
            disabled={page.viewport.scale >= MAX_SCALE}><Plus size={16} /></button>
          <span className="status-divider" />
          <button type="button" className="icon-button" title="重置视图" aria-label="重置视图"
            onClick={() => actions.setView(page.id, { ...DEFAULT_VIEW })}><RotateCcw size={15} /></button>
        </div>
      </footer>
    </div>
  );
}
