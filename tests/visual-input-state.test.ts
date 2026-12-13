import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardImages, editDrawing, emptyDrawing, visibleInkBounds, strokeBounds, drawingExportCrop, clampDrawView, drawPaperPoint, zoomDrawView, type DrawStroke } from "../components/visual-input-state.ts";
import { preparePluginSubmissionImage } from "../src/core/plugin-submissions.ts";

function clipboard(items: unknown[] = [], files: File[] = []) {
	return { items, files } as unknown as DataTransfer;
}

test("clipboard image items take precedence over duplicate file entries and plain text", () => {
	const png = new File(["png"], "clip.png", { type: "image/png" });
	const jpeg = new File(["jpg"], "clip.jpg", { type: "image/jpeg" });
	const text = { kind: "string", type: "text/plain", getAsFile() { throw new Error("text is not a file"); } };
	assert.deepEqual(clipboardImages(clipboard([text], [new File(["text"], "notes.txt", { type: "text/plain" })]), ""), []);
	assert.deepEqual(clipboardImages(clipboard([text, ...[png, jpeg].map(file => ({ kind: "file", type: file.type, getAsFile: () => file }))], [png, jpeg]), ""), [png, jpeg]);
	assert.deepEqual(clipboardImages(clipboard([{ kind: "file", type: "image/png", getAsFile: () => null }], [png]), ""), [png]);
	assert.deepEqual(clipboardImages(null, ""), []);
	assert.deepEqual(clipboardImages(clipboard([{ kind: "file", type: "image/png", getAsFile() { throw new Error("text takes priority"); } }], [png]), "Word text"), []);
});

test("drawing history clears ink and restores erasing, undo and redo in order", () => {
	const stroke: DrawStroke = { width: 6, points: [{ x: 4, y: 5 }], erase: false, color: "white" };
	const eraser: DrawStroke = { ...stroke, erase: true };
	const drawn = editDrawing(emptyDrawing, stroke);
	const erased = editDrawing(drawn, eraser);
	assert.deepEqual(editDrawing(erased, "undo").strokes, [stroke]);
	assert.deepEqual(editDrawing(editDrawing(erased, "undo"), "redo").strokes, [stroke, eraser]);
	const cleared = editDrawing(erased, "clear");
	assert.deepEqual(cleared.strokes, []);
	assert.deepEqual(editDrawing(cleared, "undo").strokes, [stroke, eraser]);
	assert.equal(editDrawing(editDrawing(cleared, "undo"), stroke).redo.length, 0);
	assert.equal(visibleInkBounds(Uint8ClampedArray.of(255, 255, 255, 0, 0, 0, 0, 0), { x: 3, y: 4, width: 2, height: 1 }), null);
	assert.deepEqual(visibleInkBounds(Uint8ClampedArray.of(255, 255, 255, 0, 0, 0, 0, 1), { x: 3, y: 4, width: 2, height: 1 }), { x: 4, y: 4, width: 1, height: 1 });
});

test("native image validation accepts a large canonical clipboard payload without regex stack overflow", () => {
	const data = "A".repeat(12 * 1024 * 1024);
	assert.equal(preparePluginSubmissionImage({ type: "image", mimeType: "image/png", data }).data, data);
	for (const malformed of ["AAAA\n", "A===", "AA=", "AA=A", "AB=="]) {
		assert.throws(() => preparePluginSubmissionImage({ type: "image", mimeType: "image/png", data: malformed }));
	}
});

test("zoom preserves a paper coordinate under the cursor and pan clamps at paper edges", () => {
	const viewport = { width: 1200, height: 800 };
	const anchor = { x: 300, y: 250 };
	const fit = clampDrawView({ x: 0, y: 0, zoom: 1 }, viewport);
	const zoomed = zoomDrawView(fit, viewport, 2, anchor);
	assert.deepEqual(drawPaperPoint(anchor, zoomed, viewport), { x: 600, y: 500 });
	assert.deepEqual(clampDrawView({ x: -4000, y: 200, zoom: 2 }, viewport), { x: -1200, y: 0, zoom: 2 });
	assert.equal(zoomDrawView(zoomed, viewport, 9, anchor).zoom, 3);
	assert.deepEqual(zoomDrawView(zoomed, viewport, 0.1, anchor), { x: 300, y: 200, zoom: 0.5 });
});

test("export bounds include ink width, pad and cap while keeping a blank board empty", () => {
	const point: DrawStroke = { points: [{ x: 100, y: 120 }], color: "white", width: 6, erase: false };
	assert.equal(strokeBounds([{ ...point, erase: true }]), null);
	assert.equal(drawingExportCrop(null), null);
	const box = strokeBounds([point]);
	assert.deepEqual(box, { x: 96, y: 116, width: 8, height: 8 });
	assert.deepEqual(drawingExportCrop(box), { x: -28, y: -8, width: 256, height: 256, scale: 2, pixelWidth: 512, pixelHeight: 512 });
	const wide = drawingExportCrop({ x: 25, y: 50, width: 2300, height: 900 })!;
	assert.equal(wide.x, -7);
	assert.equal(wide.y, 18);
	assert.equal(wide.pixelWidth, 2000);
	assert.ok(wide.pixelHeight < 2000);
});
