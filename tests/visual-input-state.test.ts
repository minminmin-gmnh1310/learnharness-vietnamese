import assert from "node:assert/strict";
import { test } from "node:test";
import { clipboardImages, editDrawing, emptyDrawing, hasVisibleInk, type DrawStroke } from "../components/visual-input-state.ts";
import { preparePluginSubmissionImage } from "../src/core/plugin-submissions.ts";

function clipboard(items: unknown[] = [], files: File[] = []) {
	return { items, files } as unknown as DataTransfer;
}

test("clipboard image items take precedence over duplicate file entries and plain text", () => {
	const png = new File(["png"], "clip.png", { type: "image/png" });
	const jpeg = new File(["jpg"], "clip.jpg", { type: "image/jpeg" });
	const text = { kind: "string", type: "text/plain", getAsFile() { throw new Error("text is not a file"); } };
	assert.deepEqual(clipboardImages(clipboard([text], [new File(["text"], "notes.txt", { type: "text/plain" })])), []);
	assert.deepEqual(clipboardImages(clipboard([text, ...[png, jpeg].map(file => ({ kind: "file", type: file.type, getAsFile: () => file }))], [png, jpeg])), [png, jpeg]);
	assert.deepEqual(clipboardImages(clipboard([{ kind: "file", type: "image/png", getAsFile: () => null }], [png])), [png]);
	assert.deepEqual(clipboardImages(null), []);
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
	assert.equal(hasVisibleInk(Uint8ClampedArray.of(255, 255, 255, 0, 0, 0, 0, 0)), false);
	assert.equal(hasVisibleInk(Uint8ClampedArray.of(255, 255, 255, 0, 0, 0, 0, 1)), true);
});

test("native image validation accepts a large canonical clipboard payload without regex stack overflow", () => {
	const data = "A".repeat(12 * 1024 * 1024);
	assert.equal(preparePluginSubmissionImage({ type: "image", mimeType: "image/png", data }).data, data);
	for (const malformed of ["AAAA\n", "A===", "AA=", "AA=A", "AB=="]) {
		assert.throws(() => preparePluginSubmissionImage({ type: "image", mimeType: "image/png", data: malformed }));
	}
});
