import type { Context } from "konva/lib/Context";
import type { Bounds, InkPoint, Stroke, XY } from "../types/ink";

const tipWidth = (width: number, pressure: number) => width * (0.28 + 0.72 * pressure);

export function drawInk(context: Context, points: readonly InkPoint[], width: number, color: string) {
  if (!points.length) return;
  context.setAttr("lineCap", "round");
  context.setAttr("lineJoin", "round");
  context.setAttr("strokeStyle", color);
  const first = points[0];
  if (points.length === 1) {
    context.setAttr("fillStyle", color);
    context.beginPath();
    context.arc(first.x, first.y, tipWidth(width, first.pressure) / 2, 0, Math.PI * 2, false);
    context.fill();
    return;
  }

  let previous = first;
  let lineWidth = tipWidth(width, (first.pressure + points[1].pressure) / 2);
  context.beginPath();
  context.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    const nextWidth = tipWidth(width, (previous.pressure + point.pressure) / 2);
    if (Math.abs(nextWidth - lineWidth) >= 0.15) {
      context.setAttr("lineWidth", lineWidth);
      context.stroke();
      context.beginPath();
      context.moveTo(previous.x, previous.y);
      lineWidth = nextWidth;
    }
    context.lineTo(point.x, point.y);
    previous = point;
  }
  context.setAttr("lineWidth", lineWidth);
  context.stroke();
}

export function outline(context: Context, box: Bounds, scale: number, stroke: string, fill?: string) {
  context.save();
  context.setAttr("lineWidth", 1 / scale);
  context.setAttr("strokeStyle", stroke);
  context.setLineDash([5 / scale, 4 / scale]);
  if (fill) {
    context.setAttr("fillStyle", fill);
    context.fillRect(box.x, box.y, box.width, box.height);
  }
  context.strokeRect(box.x, box.y, box.width, box.height);
  context.restore();
}

export function drawSelectionPath(context: Context, points: readonly XY[], scale: number) {
  if (points.length < 2) return;
  context.save();
  context.setAttr("lineWidth", 1.5 / scale);
  context.setAttr("strokeStyle", "#34766b");
  context.setAttr("fillStyle", "rgba(52, 118, 107, 0.10)");
  context.setLineDash([5 / scale, 4 / scale]);
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) context.lineTo(point.x, point.y);
  context.closePath();
  context.fill();
  context.stroke();
  context.restore();
}

export function drawOffsetInk(context: Context, strokes: readonly Stroke[], offset: XY) {
  context.save();
  context.translate(offset.x, offset.y);
  for (const stroke of strokes) drawInk(context, stroke.points, stroke.width, stroke.color);
  context.restore();
}
