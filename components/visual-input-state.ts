export const MAX_DRAFT_IMAGES = 4;
export const MAX_DRAFT_IMAGE_BYTES = 12 * 1024 * 1024;
export const DRAFT_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function clipboardImages(data: Pick<DataTransfer, "items" | "files"> | null): File[] {
	if (!data) return [];
	const items = Array.from(data.items ?? []).flatMap(item => {
		if (item.kind !== "file" || !item.type.startsWith("image/")) return [];
		const file = item.getAsFile();
		return file ? [file] : [];
	});
	// Chromium exposes the same files in both collections.
	return items.length ? items : Array.from(data.files ?? []).filter(file => file.type.startsWith("image/"));
}

export type DrawPoint = { x: number; y: number };
export type DrawStroke = { color: string; width: number; erase: boolean; points: DrawPoint[] };
export type DrawingHistory = { strokes: readonly DrawStroke[]; undo: readonly (readonly DrawStroke[])[]; redo: readonly (readonly DrawStroke[])[] };
export const emptyDrawing: DrawingHistory = { strokes: [], undo: [], redo: [] };

export function editDrawing(history: DrawingHistory, action: DrawStroke | "clear" | "undo" | "redo"): DrawingHistory {
	if (action === "undo") {
		const previous = history.undo.at(-1);
		return previous ? { strokes: previous, undo: history.undo.slice(0, -1), redo: [...history.redo, history.strokes] } : history;
	}
	if (action === "redo") {
		const next = history.redo.at(-1);
		return next ? { strokes: next, undo: [...history.undo, history.strokes], redo: history.redo.slice(0, -1) } : history;
	}
	if (action === "clear" && !history.strokes.length) return history;
	return { strokes: action === "clear" ? [] : [...history.strokes, action], undo: [...history.undo, history.strokes], redo: [] };
}

/** Test the transparent ink layer, so a drawing erased completely is blank. */
export function hasVisibleInk(pixels: Uint8ClampedArray): boolean {
	for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
	return false;
}
