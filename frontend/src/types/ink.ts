export type XY = { x: number; y: number };
export type InkPoint = XY & { t: number; pressure: number };
export type Bounds = XY & { width: number; height: number };
export type Viewport = XY & { scale: number };
export type Paper = "blank" | "dots" | "grid";
export type Tool = "pen" | "eraser" | "lasso" | "hand";

export type Stroke = {
  id: string;
  pageId: string;
  points: readonly InkPoint[];
  width: number;
  color: string;
  bbox: Bounds;
};

export type DraftPage = {
  id: string;
  title: string;
  paper: Paper;
  viewport: Viewport;
  revision: number;
  strokes: readonly Stroke[];
};

export type DraftDocument = {
  schemaVersion: 1;
  activePageId: string;
  pages: readonly DraftPage[];
};

export type MathRegion = {
  id: string;
  pageId: string;
  revision: number;
  strokeIds: readonly string[];
  bbox: Bounds;
};
