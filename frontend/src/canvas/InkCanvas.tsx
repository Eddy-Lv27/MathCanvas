import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { Group as KonvaGroup } from "konva/lib/Group";
import type { Layer as KonvaLayer } from "konva/lib/Layer";
import type { Context } from "konva/lib/Context";
import { Group, Layer, Shape, Stage } from "react-konva/lib/ReactKonvaCore.js";
import type { Bounds, DraftPage, InkPoint, MathRegion, Stroke, Tool, Viewport, XY } from "../types/ink";
import {
  clamp, contains, expand, hitsStroke, limitView, makeStroke, MAX_COORDINATE, MAX_STROKE_POINTS,
  pointBounds, screenToDocument, StrokeIndex, touchesPolygon, union, zoomAt,
} from "./geometry";
import { drawInk, drawOffsetInk, drawSelectionPath, outline } from "./draw";

type Props = {
  page: DraftPage;
  regions: readonly MathRegion[];
  index: StrokeIndex;
  tool: Tool;
  width: number;
  color: string;
  showRegions: boolean;
  onStroke: (stroke: Stroke) => void;
  onErase: (id: string, ids: ReadonlySet<string>) => void;
  onMove: (id: string, ids: ReadonlySet<string>, delta: XY) => void;
  onView: (id: string, view: Viewport) => void;
  onSelection: (ids: ReadonlySet<string>) => void;
  onInkTouch: (area: Bounds) => void;
  onInkEnd: () => void;
  renderResults: (visible: Bounds) => ReactNode;
};

type Gesture =
  | { kind: "pen"; pointer: number; points: InkPoint[]; color: string; width: number }
  | { kind: "erase"; pointer: number; last: XY; ids: Set<string> }
  | { kind: "lasso"; pointer: number; points: XY[] }
  | { kind: "move"; pointer: number; start: XY; delta: XY; strokes: readonly Stroke[]; box: Bounds }
  | { kind: "pan"; pointer: number; start: XY; view: Viewport };

const ERASER_RADIUS = 13;
const ZERO = { x: 0, y: 0 };

function isEditor(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable]");
}

function canvasOrigin(element: HTMLDivElement): XY {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + element.clientLeft, y: rect.top + element.clientTop };
}

function screenPoint(event: MouseEvent, origin: XY): XY {
  return { x: event.clientX - origin.x, y: event.clientY - origin.y };
}

function inkPoint(event: PointerEvent, world: XY, previous?: InkPoint): InkPoint {
  return {
    x: clamp(world.x, -MAX_COORDINATE, MAX_COORDINATE),
    y: clamp(world.y, -MAX_COORDINATE, MAX_COORDINATE),
    t: Math.max(previous?.t ?? 0, performance.timeOrigin + event.timeStamp),
    pressure: event.pointerType === "pen" ? (event.type === "pointerup" ? previous?.pressure ?? 0.5 : event.pressure) : 1,
  };
}

function addPoint(points: InkPoint[], point: InkPoint, scale: number) {
  const previous = points.at(-1);
  if (points.length >= MAX_STROKE_POINTS ||
      (previous && Math.hypot(point.x - previous.x, point.y - previous.y) * scale < 0.35)) return;
  points.push(point);
}

export function InkCanvas(props: Props) {
  const root = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const inkLayer = useRef<KonvaLayer>(null);
  const liveLayer = useRef<KonvaLayer>(null);
  const inkGroup = useRef<KonvaGroup>(null);
  const liveGroup = useRef<KonvaGroup>(null);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const data = useRef(props);
  const view = useRef(props.page.viewport);
  const gesture = useRef<Gesture | null>(null);
  const selection = useRef<ReadonlySet<string>>(new Set());
  const hover = useRef<XY | null>(null);
  const space = useRef(false);

  function repaint() {
    inkLayer.current?.batchDraw();
    liveLayer.current?.batchDraw();
  }

  function applyView(next: Viewport) {
    view.current = next;
    for (const group of [inkGroup.current, liveGroup.current]) {
      group?.position(next);
      group?.scale({ x: next.scale, y: next.scale });
    }
    if (paper.current) {
      const step = 24 * next.scale;
      paper.current.style.backgroundSize = step + "px " + step + "px";
      paper.current.style.backgroundPosition = (next.x % step) + "px " + (next.y % step) + "px";
    }
    if (results.current) {
      results.current.style.transform = "translate(" + next.x + "px, " + next.y + "px) scale(" + next.scale + ")";
    }
    repaint();
  }

  function setSelection(ids: ReadonlySet<string>) {
    selection.current = ids;
    data.current.onSelection(ids);
    liveLayer.current?.batchDraw();
  }

  function abort() {
    const active = gesture.current;
    if (!active) return;
    gesture.current = null;
    if (root.current) delete root.current.dataset.gesture;
    if (root.current?.hasPointerCapture(active.pointer)) root.current.releasePointerCapture(active.pointer);
    if (active.kind === "pan") applyView(data.current.page.viewport);
    if (active.kind === "pen" || active.kind === "erase" || active.kind === "move") data.current.onInkEnd();
    repaint();
  }

  useLayoutEffect(() => {
    const element = root.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width: Math.max(1, width), height: Math.max(1, height) });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const before = data.current;
    data.current = props;
    if (before.tool !== props.tool) {
      abort();
      if (props.tool !== "lasso") setSelection(new Set());
    }
    if (selection.current.size && before.page.strokes !== props.page.strokes) {
      setSelection(new Set(props.page.strokes.filter(stroke => selection.current.has(stroke.id)).map(stroke => stroke.id)));
    }
    if (gesture.current?.kind !== "pan") applyView(props.page.viewport);
  });

  useEffect(() => {
    const element = root.current!;
    function onWheel(event: WheelEvent) {
      if (event.target instanceof Element && event.target.closest("[data-ink-control]")) return;
      event.preventDefault();
      if (gesture.current) return;
      const current = view.current;
      const pixels = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      const next = event.ctrlKey || event.metaKey
        ? zoomAt(current, screenPoint(event, canvasOrigin(element)),
          current.scale * Math.exp(clamp(-event.deltaY * pixels * 0.002, -0.6, 0.6)))
        : limitView({ ...current, x: current.x - event.deltaX * pixels, y: current.y - event.deltaY * pixels });
      applyView(next);
      data.current.onView(data.current.page.id, next);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (isEditor(event.target) || window.document.querySelector("dialog[open]")) return;
      if (event.code === "Space" && !(event.target instanceof HTMLElement && event.target.closest("button"))) {
        event.preventDefault();
        space.current = true;
        element.dataset.space = "true";
      }
      if (event.key === "Escape") {
        abort();
        if (selection.current.size) setSelection(new Set());
      }
      if (event.key === "Delete" && selection.current.size) {
        event.preventDefault();
        data.current.onErase(data.current.page.id, selection.current);
        setSelection(new Set());
      }
    }
    function clearSpace() {
      space.current = false;
      delete element.dataset.space;
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.code === "Space") clearSpace();
    }
    function onBlur() {
      clearSpace();
      abort();
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  function eraseSegment(active: Extract<Gesture, { kind: "erase" }>, point: XY) {
    const radius = ERASER_RADIUS / view.current.scale;
    const box = expand(pointBounds([active.last, point]), radius);
    data.current.onInkTouch(box);
    const sizeBefore = active.ids.size;
    for (const stroke of data.current.index.query(box)) {
      if (!active.ids.has(stroke.id) && hitsStroke(stroke, active.last, point, radius)) active.ids.add(stroke.id);
    }
    active.last = point;
    if (sizeBefore !== active.ids.size) inkLayer.current?.batchDraw();
  }

  function onDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current || !event.isPrimary || ![0, 1, 5].includes(event.button) ||
        (event.target instanceof Element && event.target.closest("[data-ink-control]"))) return;
    const element = event.currentTarget;
    // Commit a focused title or setting before beginning a gesture.
    element.focus({ preventScroll: true });
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
    const point = screenPoint(event.nativeEvent, canvasOrigin(element));
    const world = screenToDocument(point, view.current);
    const pointer = event.pointerId;
    if (event.button === 1 || space.current || props.tool === "hand") {
      gesture.current = { kind: "pan", pointer, start: point, view: view.current };
    } else if (props.tool === "eraser" || event.button === 5) {
      const active: Extract<Gesture, { kind: "erase" }> = { kind: "erase", pointer, last: world, ids: new Set() };
      gesture.current = active;
      eraseSegment(active, world);
    } else if (props.tool === "lasso") {
      const selected = props.page.strokes.filter(stroke => selection.current.has(stroke.id));
      const box = selected.length ? selected.map(stroke => stroke.bbox).reduce(union) : null;
      if (box && contains(expand(box, 5 / view.current.scale), world)) {
        gesture.current = { kind: "move", pointer, start: world, delta: ZERO, strokes: selected, box };
        props.onInkTouch(box);
        inkLayer.current?.batchDraw();
      } else {
        setSelection(new Set());
        gesture.current = { kind: "lasso", pointer, points: [world] };
      }
    } else {
      gesture.current = { kind: "pen", pointer, color: props.color, width: props.width,
        points: [inkPoint(event.nativeEvent, world)] };
      props.onInkTouch(expand(pointBounds([world]), props.width / 2));
    }
    element.dataset.gesture = gesture.current.kind;
    liveLayer.current?.batchDraw();
  }

  function onMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    const origin = canvasOrigin(event.currentTarget);
    const point = screenPoint(event.nativeEvent, origin);
    const world = screenToDocument(point, view.current);
    hover.current = event.pointerType === "touch" ? null : world;
    if (!active || active.pointer !== event.pointerId) {
      if (props.tool === "eraser") liveLayer.current?.batchDraw();
      return;
    }
    if (active.kind === "pan") {
      applyView(limitView({ ...active.view, x: active.view.x + point.x - active.start.x,
        y: active.view.y + point.y - active.start.y }));
    } else if (active.kind === "pen") {
      props.onInkTouch(expand(pointBounds([active.points.at(-1)!, world]), active.width / 2));
      const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const sample of samples.length ? samples : [event.nativeEvent]) {
        const doc = screenToDocument(screenPoint(sample, origin), view.current);
        addPoint(active.points, inkPoint(sample, doc, active.points.at(-1)), view.current.scale);
      }
    } else if (active.kind === "erase") {
      eraseSegment(active, world);
    } else if (active.kind === "move") {
      active.delta = { x: world.x - active.start.x, y: world.y - active.start.y };
      props.onInkTouch({ ...active.box, x: active.box.x + active.delta.x, y: active.box.y + active.delta.y });
    } else if (active.points.length < 1024) {
      const previous = active.points.at(-1)!;
      if (Math.hypot(world.x - previous.x, world.y - previous.y) * view.current.scale >= 3) active.points.push(world);
    }
    liveLayer.current?.batchDraw();
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    const world = screenToDocument(screenPoint(event.nativeEvent, canvasOrigin(event.currentTarget)), view.current);
    gesture.current = null;
    delete event.currentTarget.dataset.gesture;
    if (active.kind === "pen") {
      props.onInkTouch(expand(pointBounds([active.points.at(-1)!, world]), active.width / 2));
      addPoint(active.points, inkPoint(event.nativeEvent, world, active.points.at(-1)), view.current.scale);
      props.onStroke(makeStroke(crypto.randomUUID(), props.page.id, active.points, active.width, active.color));
    } else if (active.kind === "pan") {
      props.onView(props.page.id, view.current);
    } else if (active.kind === "erase") {
      eraseSegment(active, world);
      props.onErase(props.page.id, active.ids);
    } else if (active.kind === "move") {
      props.onMove(props.page.id, selection.current, { x: world.x - active.start.x, y: world.y - active.start.y });
    } else {
      active.points.push(world);
      setSelection(new Set(props.index.query(pointBounds(active.points))
        .filter(stroke => touchesPolygon(stroke, active.points)).map(stroke => stroke.id)));
    }
    if (active.kind === "pen" || active.kind === "erase" || active.kind === "move") props.onInkEnd();
    repaint();
  }

  function cancel(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointer === event.pointerId) abort();
    delete event.currentTarget.dataset.gesture;
  }

  const scenes = useMemo(() => ({
    ink(context: Context) {
      const { x, y, scale } = view.current;
      const visible = { x: -x / scale, y: -y / scale, width: size.width / scale, height: size.height / scale };
      const active = gesture.current;
      const hidden = active?.kind === "erase" ? active.ids : active?.kind === "move" ? selection.current : null;
      for (const stroke of data.current.index.query(visible)) {
        if (!hidden?.has(stroke.id)) drawInk(context, stroke.points, stroke.width, stroke.color);
      }
    },
    overlay(context: Context) {
      const { scale } = view.current;
      const { page, regions, showRegions, tool } = data.current;
      const active = gesture.current;
      if (showRegions) {
        for (const region of regions) outline(context, expand(region.bbox, 6 / scale), scale, "#609285");
      }
      if (active?.kind === "move") {
        drawOffsetInk(context, active.strokes, active.delta);
        outline(context, expand({ ...active.box, x: active.box.x + active.delta.x, y: active.box.y + active.delta.y },
          5 / scale), scale, "#34766b", "rgba(52, 118, 107, 0.08)");
      } else if (selection.current.size) {
        const selected = page.strokes.filter(stroke => selection.current.has(stroke.id));
        if (selected.length) outline(context, expand(selected.map(stroke => stroke.bbox).reduce(union), 5 / scale),
          scale, "#34766b", "rgba(52, 118, 107, 0.08)");
      }
      if (active?.kind === "pen") drawInk(context, active.points, active.width, active.color);
      if (active?.kind === "lasso") drawSelectionPath(context, active.points, scale);
      const cursor = active?.kind === "erase" ? active.last : tool === "eraser" ? hover.current : null;
      if (cursor) {
        context.beginPath();
        context.setAttr("strokeStyle", "#66817c");
        context.setAttr("lineWidth", 1 / scale);
        context.arc(cursor.x, cursor.y, ERASER_RADIUS / scale, 0, Math.PI * 2, false);
        context.stroke();
      }
    },
  }), [size]);

  const { x, y, scale } = props.page.viewport;
  const visible = { x: -x / scale, y: -y / scale, width: size.width / scale, height: size.height / scale };
  return (
    <div ref={root} className="ink-canvas" data-tool={props.tool} tabIndex={0}
      role="region" aria-label="手写画布" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={finish}
      onPointerCancel={cancel} onLostPointerCapture={cancel} onContextMenu={event => event.preventDefault()}
      onPointerLeave={() => { hover.current = null; liveLayer.current?.batchDraw(); }}>
      <div ref={paper} className={"paper paper--" + props.page.paper} aria-hidden="true" />
      <Stage width={size.width} height={size.height} className="ink-stage" aria-hidden="true">
        <Layer ref={inkLayer} listening={false}><Group ref={inkGroup}><Shape sceneFunc={scenes.ink} /></Group></Layer>
        <Layer ref={liveLayer} listening={false}><Group ref={liveGroup}><Shape sceneFunc={scenes.overlay} /></Group></Layer>
      </Stage>
      <div ref={results} className="ink-results">{props.renderResults(visible)}</div>
    </div>
  );
}
