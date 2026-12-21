import type { DraftDocument, DraftPage, InkPoint, Paper, Stroke, Viewport } from "../types/ink";
import { makeStroke, MAX_COORDINATE, MAX_SCALE, MAX_STROKE_POINTS, MAX_STROKES, MIN_SCALE } from "../canvas/geometry";

export const DRAFT_KEY = "mathcanvas:notebook:v1";
export const MAX_DRAFT_BYTES = 64_000_000;
export const MAX_DOCUMENT_POINTS = 100_000;
export const MAX_PAGES = 80;
export const DEFAULT_VIEW: Viewport = { x: 0, y: 0, scale: 1 };
const PAPERS: Paper[] = ["blank", "dots", "grid"];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);

function invalid(): never {
  throw new Error("草稿格式无效，或已超出可打开的大小。");
}

export function newPage(title = "未命名草稿"): DraftPage {
  return { id: crypto.randomUUID(), title, paper: "blank", viewport: { ...DEFAULT_VIEW }, revision: 0, strokes: [] };
}

export function newDocument(): DraftDocument {
  const page = newPage();
  return { schemaVersion: 1, activePageId: page.id, pages: [page] };
}

function readPoint(value: unknown): InkPoint {
  if (!isRecord(value) ||
      !isNumber(value.x, -MAX_COORDINATE, MAX_COORDINATE) ||
      !isNumber(value.y, -MAX_COORDINATE, MAX_COORDINATE) ||
      !isNumber(value.t, 0, Number.MAX_SAFE_INTEGER) ||
      !isNumber(value.pressure, 0, 1)) return invalid();
  return { x: value.x, y: value.y, t: value.t, pressure: value.pressure };
}

function readStroke(value: unknown, pageId: string, knownIds: Set<string>): Stroke {
  if (!isRecord(value) || !validId(value.id) || knownIds.has(value.id) || value.pageId !== pageId ||
      typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color) ||
      !isNumber(value.width, 0.5, 20) ||
      !Array.isArray(value.points) || value.points.length < 1 || value.points.length > MAX_STROKE_POINTS) return invalid();
  knownIds.add(value.id);
  return makeStroke(value.id, pageId, value.points.map(readPoint), value.width, value.color);
}

function isPaper(value: unknown): value is Paper {
  return PAPERS.some(paper => paper === value);
}

function readPage(value: unknown, knownIds: Set<string>, strokeIds: Set<string>): DraftPage {
  if (!isRecord(value) || !validId(value.id) || knownIds.has(value.id) ||
      typeof value.title !== "string" || !value.title.trim() || value.title.length > 80 ||
      !isPaper(value.paper) || !isNumber(value.revision, 0, Number.MAX_SAFE_INTEGER / 2) ||
      !Number.isSafeInteger(value.revision) || !Array.isArray(value.strokes) || value.strokes.length > MAX_STROKES) return invalid();
  const view = value.viewport;
  if (!isRecord(view) || !isNumber(view.x, -MAX_COORDINATE, MAX_COORDINATE) ||
      !isNumber(view.y, -MAX_COORDINATE, MAX_COORDINATE) || !isNumber(view.scale, MIN_SCALE, MAX_SCALE)) return invalid();
  const id = value.id;
  knownIds.add(id);
  return {
    id, title: value.title, paper: value.paper, revision: value.revision,
    viewport: { x: view.x, y: view.y, scale: view.scale },
    strokes: value.strokes.map(stroke => readStroke(stroke, id, strokeIds)),
  };
}

export function parseDraft(text: string): DraftDocument {
  if (text.length > MAX_DRAFT_BYTES) return invalid();
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.schemaVersion !== 1) throw new Error("此草稿版本暂不受支持。");
  if (!validId(value.activePageId) || !Array.isArray(value.pages) || !value.pages.length || value.pages.length > MAX_PAGES) return invalid();
  const seen = new Set<string>();
  const strokeIds = new Set<string>();
  const pages = value.pages.map(page => readPage(page, seen, strokeIds));
  if (!seen.has(value.activePageId) || countPoints(pages) > MAX_DOCUMENT_POINTS) return invalid();
  return { schemaVersion: 1, activePageId: value.activePageId, pages };
}

export function countPoints(pages: readonly DraftPage[]) {
  return pages.reduce((total, page) =>
    page.strokes.reduce((count, stroke) => count + stroke.points.length, total), 0);
}

export function downloadDraft(document: DraftDocument) {
  const blob = new Blob([JSON.stringify(document)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = "MathCanvas.mathcanvas.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
