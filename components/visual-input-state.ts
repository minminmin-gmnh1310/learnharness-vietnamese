export const MAX_DRAFT_IMAGES = 4;
export const MAX_DRAFT_IMAGE_BYTES = 12 * 1024 * 1024;
export const DRAFT_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function clipboardImages(data: Pick<DataTransfer, "items" | "files"> | null, text: string): File[] {
	if (!data || text !== "") return [];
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
export const DRAW_PAPER = { width: 2400, height: 1600 };
export type DrawSize = { width: number; height: number };
export type DrawView = DrawPoint & { zoom: number };
export type DrawBox = DrawPoint & DrawSize;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function drawScale(view: DrawView, viewport: DrawSize): number {
	return view.zoom * Math.min(viewport.width / DRAW_PAPER.width, viewport.height / DRAW_PAPER.height);
}

export function clampDrawView(view: DrawView, viewport: DrawSize): DrawView {
	const scale = drawScale(view, viewport);
	const axis = (offset: number, screen: number, paper: number) => paper <= screen
		? (screen - paper) / 2 : clamp(offset, screen - paper, 0);
	return { zoom: view.zoom, x: axis(view.x, viewport.width, DRAW_PAPER.width * scale), y: axis(view.y, viewport.height, DRAW_PAPER.height * scale) };
}

export function drawPaperPoint(point: DrawPoint, view: DrawView, viewport: DrawSize): DrawPoint {
	const scale = drawScale(view, viewport);
	return { x: (point.x - view.x) / scale, y: (point.y - view.y) / scale };
}

export function zoomDrawView(view: DrawView, viewport: DrawSize, zoom: number, anchor: DrawPoint): DrawView {
	const paper = drawPaperPoint(anchor, view, viewport);
	zoom = clamp(zoom, 0.5, 3);
	const scale = drawScale({ ...view, zoom }, viewport);
	return clampDrawView({ zoom, x: anchor.x - paper.x * scale, y: anchor.y - paper.y * scale }, viewport);
}

export function strokeBounds(strokes: readonly DrawStroke[]): DrawBox | null {
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const stroke of strokes) {
		if (stroke.erase) continue;
		const radius = stroke.width / 2 + 1;
		for (const { x, y } of stroke.points) {
			left = Math.min(left, x - radius); top = Math.min(top, y - radius);
			right = Math.max(right, x + radius); bottom = Math.max(bottom, y + radius);
		}
	}
	if (!Number.isFinite(left)) return null;
	const x = Math.floor(Math.max(0, left)), y = Math.floor(Math.max(0, top));
	return { x, y, width: Math.ceil(Math.min(DRAW_PAPER.width, right)) - x, height: Math.ceil(Math.min(DRAW_PAPER.height, bottom)) - y };
}

export function visibleInkBounds(pixels: Uint8ClampedArray, box: DrawBox): DrawBox | null {
	let left = box.width, top = box.height, right = -1, bottom = -1;
	for (let y = 0; y < box.height; y++) for (let x = 0; x < box.width; x++) {
		if (!pixels[(y * box.width + x) * 4 + 3]) continue;
		left = Math.min(left, x); right = Math.max(right, x);
		top = Math.min(top, y); bottom = y;
	}
	return right < 0 ? null : { x: box.x + left, y: box.y + top, width: right - left + 1, height: bottom - top + 1 };
}

export function drawingExportCrop(bounds: DrawBox | null) {
	if (!bounds) return null;
	const width = Math.max(256, bounds.width + 64), height = Math.max(256, bounds.height + 64);
	const scale = Math.min(2, 2000 / Math.max(width, height));
	return { x: bounds.x + (bounds.width - width) / 2, y: bounds.y + (bounds.height - height) / 2,
		width, height, scale, pixelWidth: Math.max(1, Math.floor(width * scale)), pixelHeight: Math.max(1, Math.floor(height * scale)) };
}
