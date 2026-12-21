import { describe, expect, it } from "vitest";
import { makeStroke } from "../canvas/geometry";
import { newDocument, parseDraft } from "../services/drafts";
import { createDraftStore } from "./draftStore";

const dot = (pageId: string, id: string, x = 12) =>
  makeStroke(id, pageId, [{ x, y: 10, t: 20, pressure: 0.65 }], 2.5, "#23342d");

describe("draft notebook", () => {
  it("commits each edit once and keeps revision increasing through undo and redo", () => {
    const doc = newDocument();
    const store = createDraftStore(doc);
    const { addStroke, erase, step } = store.getState();
    const id = doc.activePageId;
    addStroke(dot(id, "a"));
    addStroke(dot(id, "b"));
    erase(id, new Set(["a", "b"]));
    expect(store.getState().doc.pages[0]).toMatchObject({ revision: 3, strokes: [] });
    step("undo");
    expect(store.getState().doc.pages[0].strokes.map(stroke => stroke.id)).toEqual(["a", "b"]);
    expect(store.getState().doc.pages[0].revision).toBe(4);
    step("redo");
    expect(store.getState().doc.pages[0]).toMatchObject({ revision: 5, strokes: [] });
    step("undo");
    addStroke(dot(id, "c"));
    expect(store.getState().histories[id].redo).toEqual([]);
  });

  it("keeps timings and pressure on move and isolates histories by page", () => {
    const doc = newDocument();
    const store = createDraftStore(doc);
    const { addStroke, addPage, move, switchPage, step } = store.getState();
    const first = doc.activePageId;
    addStroke(dot(first, "a"));
    move(first, new Set(["a"]), { x: 5, y: -4 });
    addPage();
    const second = store.getState().doc.activePageId;
    addStroke(dot(second, "b"));
    step("undo");
    expect(store.getState().doc.pages[0].strokes[0].points[0]).toEqual({ x: 17, y: 6, t: 20, pressure: 0.65 });
    expect(store.getState().doc.pages[1].strokes).toEqual([]);
    switchPage(first);
    step("undo");
    expect(store.getState().doc.pages[0].strokes[0].points[0].x).toBe(12);
  });

  it("restores stable coordinates and discards imported render objects and stale bounds", () => {
    const doc = newDocument();
    const store = createDraftStore(doc);
    store.getState().addStroke(dot(doc.activePageId, "a"));
    store.getState().setView(doc.activePageId, { scale: 1.75, x: 19, y: -22 });
    store.getState().setPaper(doc.activePageId, "grid");
    const saved = store.getState().doc;
    const exported = structuredClone(saved);
    exported.pages[0].strokes[0].bbox.x = 99;
    const text = JSON.stringify({ ...exported, systemObjects: [{ id: "ghost" }] });
    expect(parseDraft(text)).toEqual(saved);
    expect(() => parseDraft(text.replace('"schemaVersion":1', '"schemaVersion":99'))).toThrow("版本");
    expect(() => parseDraft(text.replace('"pressure":0.65', '"pressure":10'))).toThrow("格式");
  });
});
