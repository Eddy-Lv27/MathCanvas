import { createStore } from "zustand/vanilla";
import { MAX_COORDINATE, MAX_STROKES, offsetStroke } from "../canvas/geometry";
import { countPoints, MAX_DOCUMENT_POINTS, MAX_PAGES, newPage } from "../services/drafts";
import type { DraftDocument, DraftPage, Paper, Stroke, Viewport, XY } from "../types/ink";

type Edit = { before: DraftPage["strokes"]; after: DraftPage["strokes"] };
type History = { undo: Edit[]; redo: Edit[] };
const EMPTY_HISTORY: History = { undo: [], redo: [] };
const MAX_HISTORY = 60;

type DraftState = {
  doc: DraftDocument;
  histories: Record<string, History>;
  replaceDocument: (doc: DraftDocument) => void;
  addPage: () => void;
  switchPage: (id: string) => void;
  deletePage: (id: string) => void;
  rename: (id: string, title: string) => void;
  setPaper: (id: string, paper: Paper) => void;
  setView: (id: string, viewport: Viewport) => void;
  addStroke: (stroke: Stroke) => boolean;
  erase: (id: string, strokeIds: ReadonlySet<string>) => void;
  move: (id: string, strokeIds: ReadonlySet<string>, delta: XY) => void;
  step: (direction: "undo" | "redo") => void;
};

const findPage = (doc: DraftDocument, id: string) => doc.pages.find(page => page.id === id);
const updatePage = (doc: DraftDocument, page: DraftPage): DraftDocument =>
  ({ ...doc, pages: doc.pages.map(item => item.id === page.id ? page : item) });

export function createDraftStore(initial: DraftDocument) {
  return createStore<DraftState>()((set, get) => {
    function update(id: string, patch: Partial<DraftPage>) {
      const { doc } = get();
      const page = findPage(doc, id);
      if (page) set({ doc: updatePage(doc, { ...page, ...patch }) });
    }

    function edit(page: DraftPage, after: DraftPage["strokes"]) {
      const { doc, histories } = get();
      const history = histories[page.id] ?? EMPTY_HISTORY;
      set({
        doc: updatePage(doc, { ...page, strokes: after, revision: page.revision + 1 }),
        histories: {
          ...histories,
          [page.id]: { undo: [...history.undo.slice(1 - MAX_HISTORY), { before: page.strokes, after }], redo: [] },
        },
      });
    }

    return {
      doc: initial, histories: {},
      replaceDocument: doc => set({ doc, histories: {} }),
      addPage: () => {
        const { doc } = get();
        if (doc.pages.length >= MAX_PAGES) return;
        const titles = new Set(doc.pages.map(page => page.title));
        let number = doc.pages.length + 1;
        while (titles.has("草稿 " + number)) number++;
        const page = newPage("草稿 " + number);
        set({ doc: { ...doc, pages: [...doc.pages, page], activePageId: page.id } });
      },
      switchPage: id => {
        const { doc } = get();
        if (id !== doc.activePageId && findPage(doc, id)) set({ doc: { ...doc, activePageId: id } });
      },
      deletePage: id => {
        const { doc, histories } = get();
        const index = doc.pages.findIndex(page => page.id === id);
        if (doc.pages.length < 2 || index === -1) return;
        const pages = doc.pages.filter(page => page.id !== id);
        const nextHistories = { ...histories };
        delete nextHistories[id];
        set({ doc: { ...doc, pages, activePageId: doc.activePageId === id ?
          pages[Math.min(index, pages.length - 1)].id : doc.activePageId }, histories: nextHistories });
      },
      rename: (id, title) => {
        const name = title.trim().slice(0, 80);
        if (name && findPage(get().doc, id)?.title !== name) update(id, { title: name });
      },
      setPaper: (id, paper) => {
        if (findPage(get().doc, id)?.paper !== paper) update(id, { paper });
      },
      setView: (id, viewport) => {
        const view = findPage(get().doc, id)?.viewport;
        if (view && (view.x !== viewport.x || view.y !== viewport.y || view.scale !== viewport.scale)) update(id, { viewport });
      },
      addStroke: stroke => {
        const { doc } = get();
        const page = findPage(doc, stroke.pageId);
        if (!page || page.strokes.length >= MAX_STROKES ||
            countPoints(doc.pages) + stroke.points.length > MAX_DOCUMENT_POINTS) return false;
        edit(page, [...page.strokes, stroke]);
        return true;
      },
      erase: (id, ids) => {
        const page = findPage(get().doc, id);
        if (!page) return;
        const after = page.strokes.filter(stroke => !ids.has(stroke.id));
        if (after.length !== page.strokes.length) edit(page, after);
      },
      move: (id, ids, delta) => {
        const page = findPage(get().doc, id);
        if (!page || (!delta.x && !delta.y)) return;
        const selected = page.strokes.filter(stroke => ids.has(stroke.id));
        if (!selected.length || selected.some(stroke => stroke.points.some(point =>
          Math.abs(point.x + delta.x) > MAX_COORDINATE || Math.abs(point.y + delta.y) > MAX_COORDINATE))) return;
        edit(page, page.strokes.map(stroke => ids.has(stroke.id) ? offsetStroke(stroke, delta) : stroke));
      },
      step: direction => {
        const { doc, histories } = get();
        const page = findPage(doc, doc.activePageId)!;
        const history = histories[page.id] ?? EMPTY_HISTORY;
        const edit = history[direction].at(-1);
        if (!edit) return;
        const opposite = direction === "undo" ? "redo" : "undo";
        const strokes = direction === "undo" ? edit.before : edit.after;
        if (countPoints(doc.pages) - countPoints([page]) + countPoints([{ ...page, strokes }]) > MAX_DOCUMENT_POINTS) return;
        set({
          doc: updatePage(doc, { ...page, strokes, revision: page.revision + 1 }),
          histories: { ...histories, [page.id]: {
            ...history, [direction]: history[direction].slice(0, -1), [opposite]: [...history[opposite], edit],
          } },
        });
      },
    };
  });
}
