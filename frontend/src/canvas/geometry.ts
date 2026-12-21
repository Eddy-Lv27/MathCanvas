import type { Bounds, InkPoint, Stroke, Viewport, XY } from "../types/ink";

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
export const MAX_COORDINATE = 1_000_000;
export const MAX_STROKE_POINTS = 40_000;
export const MAX_STROKES = 10_000;

export function screenToDocument(point: XY, view: Viewport): XY {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

export function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function limitView(view: Viewport): Viewport {
  return {
    x: clamp(view.x, -MAX_COORDINATE, MAX_COORDINATE),
    y: clamp(view.y, -MAX_COORDINATE, MAX_COORDINATE),
    scale: clamp(view.scale, MIN_SCALE, MAX_SCALE),
  };
}

export function zoomAt(view: Viewport, point: XY, nextScale: number): Viewport {
  const doc = screenToDocument(point, view);
  const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
  return limitView({ x: point.x - doc.x * scale, y: point.y - doc.y * scale, scale });
}

export function pointBounds(points: readonly XY[]): Bounds {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function expand(box: Bounds, margin: number): Bounds {
  return { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin };
}

export function union(a: Bounds, b: Bounds): Bounds {
  return pointBounds([a, b, { x: a.x + a.width, y: a.y + a.height }, { x: b.x + b.width, y: b.y + b.height }]);
}

export function overlaps(a: Bounds, b: Bounds) {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

export function contains(box: Bounds, point: XY) {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

export function makeStroke(id: string, pageId: string, points: readonly InkPoint[], width: number, color: string): Stroke {
  return { id, pageId, points, width, color, bbox: expand(pointBounds(points), width / 2) };
}

export function offsetStroke(stroke: Stroke, delta: XY): Stroke {
  return {
    ...stroke,
    points: stroke.points.map(point => ({ ...point, x: point.x + delta.x, y: point.y + delta.y })),
    bbox: { ...stroke.bbox, x: stroke.bbox.x + delta.x, y: stroke.bbox.y + delta.y },
  };
}

const cross = (a: XY, b: XY, c: XY) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function pointSegmentDistance(point: XY, a: XY, b: XY) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const denominator = dx * dx + dy * dy;
  const t = denominator ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / denominator, 0, 1) : 0;
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

function segmentDistance(a: XY, b: XY, c: XY, d: XY) {
  if (overlaps(pointBounds([a, b]), pointBounds([c, d])) &&
      cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return 0;
  return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
}

export function hitsStroke(stroke: Stroke, start: XY, end: XY, radius: number) {
  return stroke.points.some((point, i) =>
    segmentDistance(start, end, stroke.points[Math.max(0, i - 1)], point) <= radius + stroke.width / 2);
}

function insidePolygon(point: XY, polygon: readonly XY[]) {
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current++) {
    const a = polygon[current];
    const b = polygon[previous];
    if ((a.y > point.y) !== (b.y > point.y) &&
        point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function touchesPolygon(stroke: Stroke, polygon: readonly XY[]) {
  if (polygon.length < 3) return false;
  if (stroke.points.some(point => insidePolygon(point, polygon))) return true;
  return polygon.some((point, i) => hitsStroke(stroke, polygon[(i + 1) % polygon.length], point, 0));
}

const CELL_SIZE = 128;
const MAX_CELLS = 256;

function cells(box: Bounds) {
  const left = Math.floor(box.x / CELL_SIZE);
  const right = Math.floor((box.x + box.width) / CELL_SIZE);
  const top = Math.floor(box.y / CELL_SIZE);
  const bottom = Math.floor((box.y + box.height) / CELL_SIZE);
  if ((right - left + 1) * (bottom - top + 1) > MAX_CELLS) return null;
  const keys: string[] = [];
  for (let x = left; x <= right; x++) {
    for (let y = top; y <= bottom; y++) keys.push(x + "," + y);
  }
  return keys;
}

export class StrokeIndex {
  private grid = new Map<string, number[]>();
  private large: number[] = [];

  constructor(private readonly strokes: readonly Stroke[]) {
    strokes.forEach((stroke, i) => {
      const keys = cells(stroke.bbox);
      if (!keys) {
        this.large.push(i);
        return;
      }
      for (const key of keys) {
        const entries = this.grid.get(key);
        if (entries) entries.push(i);
        else this.grid.set(key, [i]);
      }
    });
  }

  query(box: Bounds): Stroke[] {
    const keys = cells(box);
    if (!keys) return this.strokes.filter(stroke => overlaps(box, stroke.bbox));
    const candidates = new Set(this.large);
    for (const key of keys) {
      for (const index of this.grid.get(key) ?? []) candidates.add(index);
    }
    return [...candidates].sort((a, b) => a - b).map(i => this.strokes[i]).filter(stroke => overlaps(box, stroke.bbox));
  }
}
