"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { HandIcon, PenLineIcon, Redo2Icon, Undo2Icon, XIcon } from "lucide-react";
import { Button } from "./ui/button";
import { HostDialog } from "./host-dialog";
import { clampDrawView, drawPaperPoint, drawScale, drawingExportCrop, DRAW_PAPER, editDrawing, emptyDrawing, strokeBounds, visibleInkBounds, zoomDrawView, type DrawBox, type DrawPoint, type DrawStroke, type DrawView } from "./visual-input-state";
import { inputToolbarButtonClass } from "./attach-files-button";
import type { ImageDraft } from "./use-image-draft";

const paper = "#171b24";
const colors = [["Trắng", "#f7fbff"], ["Vàng", "#ffe27a"], ["Xanh", "#7af1ec"], ["Hồng", "#ff91ba"]] as const;
const widths = [["Mảnh", 3], ["Vừa", 6], ["Đậm", 10]] as const;

function paintStroke(ctx: CanvasRenderingContext2D, { points, erase, color, width }: DrawStroke) {
	const first = points[0];
	if (!first) return;
	ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
	ctx.strokeStyle = ctx.fillStyle = color;
	ctx.lineWidth = width;
	ctx.lineCap = ctx.lineJoin = "round";
	ctx.beginPath();
	if (points.length === 1) {
		ctx.arc(first.x, first.y, width / 2, 0, 2 * Math.PI); ctx.fill();
		return;
	}
	ctx.moveTo(first.x, first.y);
	for (let i = 1; i < points.length - 1; i++) {
		const a = points[i]!, b = points[i + 1]!;
		ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
	}
	const end = points.at(-1)!;
	ctx.lineTo(end.x, end.y); ctx.stroke();
}

export function ImageDraftPreviews({ draft }: { draft?: ImageDraft }) {
	if (!draft || (!draft.entries.length && !draft.error && !draft.adding)) return null;
	return <div className="w-full min-w-0 px-2 pt-2">
		{draft.entries.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="Ảnh đính kèm">
			{draft.entries.map(({ image, name }, index) => <li key={index} className="relative size-12 overflow-hidden rounded-md border bg-muted">
				{/* eslint-disable-next-line @next/next/no-img-element -- local data URL preview */}
				<img className="size-full object-cover" src={`data:${image.mimeType};base64,${image.data}`} alt={name} />
				<button type="button" className="absolute right-0 top-0 rounded-bl bg-background p-0.5" aria-label={`Gỡ ảnh ${index + 1}`} onClick={() => draft.remove([image])}><XIcon className="size-3" /></button>
			</li>)}
		</ul>}
		{draft.adding && <p role="status" className="text-xs text-muted-foreground">Đang xử lý ảnh…</p>}
		{draft.error && <p role="alert" className="text-xs text-destructive">{draft.error}</p>}
	</div>;
}

export function DrawButton({ draft, sendDisabled, onSend }: { draft: ImageDraft; sendDisabled: boolean; onSend(): void }) {
	const [open, setOpen] = useState(false);
	const [sendAfterClose, setSendAfterClose] = useState(false);
	const latest = useRef({ sendDisabled, onSend });
	latest.current = { sendDisabled, onSend };
	useEffect(() => {
		if (!sendAfterClose || open) return;
		const frame = requestAnimationFrame(() => {
			setSendAfterClose(false);
			if (!latest.current.sendDisabled) latest.current.onSend();
		});
		return () => cancelAnimationFrame(frame);
	}, [open, sendAfterClose]);
	return <>
		<button type="button" className={inputToolbarButtonClass} aria-label="Vẽ nháp" title="Vẽ nháp" onClick={() => setOpen(true)}><PenLineIcon className="size-4" /></button>
		{open && <DrawingBoard draft={draft} sendDisabled={sendDisabled} onClose={() => setOpen(false)} onAdded={send => {
			setSendAfterClose(send);
			setOpen(false);
		}} />}
	</>;
}

function renderDrawing(ctx: CanvasRenderingContext2D, strokes: readonly DrawStroke[]) {
	ctx.save();
	ctx.beginPath();
	ctx.rect(0, 0, DRAW_PAPER.width, DRAW_PAPER.height);
	ctx.clip();
	for (const stroke of strokes) paintStroke(ctx, stroke);
	ctx.restore();
}

function measuredDrawingBounds(strokes: readonly DrawStroke[]): DrawBox | null {
	const box = strokeBounds(strokes);
	if (!box || !strokes.some(stroke => stroke.erase)) return box;
	const probe = document.createElement("canvas");
	probe.width = box.width;
	probe.height = box.height;
	const ctx = probe.getContext("2d");
	if (!ctx) return box;
	ctx.translate(-box.x, -box.y);
	renderDrawing(ctx, strokes);
	return visibleInkBounds(ctx.getImageData(0, 0, box.width, box.height).data, box);
}

async function exportDrawing(strokes: readonly DrawStroke[], bounds: DrawBox): Promise<Blob> {
	const crop = drawingExportCrop(bounds)!;
	const output = document.createElement("canvas");
	output.width = crop.pixelWidth;
	output.height = crop.pixelHeight;
	const ctx = output.getContext("2d");
	if (!ctx) throw new Error();
	ctx.setTransform(crop.scale, 0, 0, crop.scale, -crop.x * crop.scale, -crop.y * crop.scale);
	renderDrawing(ctx, strokes);
	ctx.resetTransform();
	ctx.globalCompositeOperation = "destination-over";
	ctx.fillStyle = paper;
	ctx.fillRect(0, 0, output.width, output.height);
	const png = await new Promise<Blob | null>(resolve => output.toBlob(resolve, "image/png"));
	if (!png) throw new Error();
	return png;
}

function DrawingBoard({ draft, sendDisabled, onClose, onAdded }: { draft: ImageDraft; sendDisabled: boolean; onClose(): void; onAdded(send: boolean): void }) {
	const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
	const committed = useRef<HTMLCanvasElement | null>(null);
	const gesture = useRef<{ id: number; stroke: DrawStroke } | { id: number; pan: DrawPoint; origin: DrawView } | null>(null);
	const frame = useRef(0);
	const space = useRef(false);
	const [hand, setHand] = useState(false);
	const [history, update] = useState(emptyDrawing);
	const [viewport, setViewport] = useState({ width: 1, height: 1, dpr: 1 });
	const [view, setView] = useState<DrawView>({ x: 0, y: 0, zoom: 1 });
	const [color, setColor] = useState<string>(colors[0][1]);
	const [size, setSize] = useState<number>(widths[1][1]);
	const [erase, setErase] = useState(false);
	const [saving, setSaving] = useState(false);
	const [exportError, setExportError] = useState("");
	const exporting = useRef(false);
	const bounds = useMemo(() => strokeBounds(history.strokes), [history.strokes]);
	const [erasedBlank, setErasedBlank] = useState(false);
	const endsWithEraser = history.strokes.at(-1)?.erase === true;
	const blank = !bounds || (endsWithEraser && erasedBlank);
	useLayoutEffect(() => {
		if (endsWithEraser) setErasedBlank(!measuredDrawingBounds(history.strokes));
	}, [endsWithEraser, history.strokes]);

	useLayoutEffect(() => {
		if (!canvas) return;
		const layer = document.createElement("canvas");
		committed.current = layer;
		const observer = new ResizeObserver(() => {
			const rect = canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const next = { width: rect.width, height: rect.height, dpr: Math.min(window.devicePixelRatio || 1, 2) };
			setViewport(previous => previous.width === next.width && previous.height === next.height && previous.dpr === next.dpr ? previous : next);
		});
		observer.observe(canvas);
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame.current);
			frame.current = 0;
			committed.current = null;
		};
	}, [canvas]);

	const camera = clampDrawView(view, viewport);
	const { x, y, zoom } = camera;
	const scale = drawScale(camera, viewport);
	const { width, height, dpr } = viewport;
	const live = useRef({ camera, viewport });
	live.current = { camera, viewport };

	const paintFrame = useCallback(() => {
		const layer = committed.current;
		const ctx = canvas?.getContext("2d");
		if (!layer || !ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.globalCompositeOperation = "source-over";
		ctx.clearRect(0, 0, layer.width, layer.height);
		ctx.drawImage(layer, 0, 0);
		const active = gesture.current;
		if (active && "stroke" in active) {
			ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
			ctx.save();
			ctx.beginPath();
			ctx.rect(0, 0, DRAW_PAPER.width, DRAW_PAPER.height);
			ctx.clip();
			paintStroke(ctx, active.stroke);
			ctx.restore();
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.globalCompositeOperation = "destination-over";
		ctx.fillStyle = paper;
		ctx.fillRect(x, y, DRAW_PAPER.width * scale, DRAW_PAPER.height * scale);
		ctx.fillStyle = "#10131a";
		ctx.fillRect(0, 0, width, height);
		ctx.globalCompositeOperation = "source-over";
	}, [canvas, dpr, height, scale, width, x, y]);

	useLayoutEffect(() => {
		const layer = committed.current;
		const ctx = layer?.getContext("2d");
		if (!layer || !ctx || !canvas) return;
		const pixelWidth = Math.max(1, Math.round(width * dpr)), pixelHeight = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== pixelWidth || canvas.height !== pixelHeight || layer.width !== pixelWidth || layer.height !== pixelHeight) {
			layer.width = canvas.width = pixelWidth;
			layer.height = canvas.height = pixelHeight;
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, pixelWidth, pixelHeight);
		ctx.setTransform(scale * dpr, 0, 0, scale * dpr, x * dpr, y * dpr);
		renderDrawing(ctx, history.strokes);
		paintFrame();
	}, [canvas, dpr, height, history.strokes, paintFrame, scale, width, x, y]);

	useEffect(() => {
		if (!canvas) return;
		const wheel = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			event.preventDefault();
			if (gesture.current || exporting.current) return;
			const rect = canvas.getBoundingClientRect();
			const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
			const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
			const viewport = live.current.viewport;
			setView(previous => {
				const current = clampDrawView(previous, viewport);
				return zoomDrawView(current, viewport, current.zoom * Math.exp(-delta * 0.002), anchor);
			});
		};
		const key = (event: KeyboardEvent) => {
			if (event.code !== "Space" || event.isComposing || event.keyCode === 229 || !(event.target instanceof HTMLElement)) return;
			if (event.target.closest("input,select,textarea,button,[contenteditable=true]")) return;
			event.preventDefault();
			space.current = true;
		};
		const resetSpace = () => { space.current = false; };
		const keyUp = (event: KeyboardEvent) => { if (event.code === "Space") resetSpace(); };
		const board = canvas.closest("[role=dialog]");
		canvas.addEventListener("wheel", wheel, { passive: false });
		board?.addEventListener("keydown", key as EventListener);
		window.addEventListener("keyup", keyUp);
		window.addEventListener("blur", resetSpace);
		return () => {
			canvas.removeEventListener("wheel", wheel);
			board?.removeEventListener("keydown", key as EventListener);
			window.removeEventListener("keyup", keyUp);
			window.removeEventListener("blur", resetSpace);
		};
	}, [canvas]);

	function scheduleFrame() {
		if (frame.current) return;
		frame.current = requestAnimationFrame(() => { frame.current = 0; paintFrame(); });
	}
	const point = (event: { clientX: number; clientY: number }, rect: DOMRect) => ({ x: event.clientX - rect.left, y: event.clientY - rect.top });
	function begin(event: PointerEvent<HTMLCanvasElement>) {
		if (gesture.current || exporting.current || (event.button !== 0 && event.button !== 1)) return;
		const rect = event.currentTarget.getBoundingClientRect();
		const local = point(event, rect);
		const p = drawPaperPoint(local, camera, viewport);
		if (hand || space.current || event.button === 1) gesture.current = { id: event.pointerId, pan: local, origin: camera };
		else if (p.x < 0 || p.y < 0 || p.x > DRAW_PAPER.width || p.y > DRAW_PAPER.height) return;
		else gesture.current = { id: event.pointerId, stroke: { color, erase, width: erase ? 26 : size, points: [p] } };
		event.preventDefault();
		event.currentTarget.focus({ preventScroll: true });
		event.currentTarget.setPointerCapture(event.pointerId);
		scheduleFrame();
	}
	function move(event: PointerEvent<HTMLCanvasElement>) {
		const current = gesture.current;
		if (!current || current.id !== event.pointerId) return;
		const rect = event.currentTarget.getBoundingClientRect();
		if ("pan" in current) {
			const p = point(event, rect);
			setView(clampDrawView({ zoom: current.origin.zoom, x: current.origin.x + p.x - current.pan.x, y: current.origin.y + p.y - current.pan.y }, viewport));
			return;
		}
		const events = event.nativeEvent.getCoalescedEvents?.();
		for (const sample of events?.length ? events : [event]) current.stroke.points.push(drawPaperPoint(point(sample, rect), camera, viewport));
		scheduleFrame();
	}
	function finish(event: PointerEvent<HTMLCanvasElement>) {
		const current = gesture.current;
		if (!current || current.id !== event.pointerId) return;
		gesture.current = null;
		cancelAnimationFrame(frame.current);
		frame.current = 0;
		if ("stroke" in current) update(value => editDrawing(value, current.stroke));
	}
	function adjustZoom(factor: number) {
		if (gesture.current) return;
		setView(previous => {
			const current = clampDrawView(previous, viewport);
			return zoomDrawView(current, viewport, current.zoom * factor, { x: width / 2, y: height / 2 });
		});
	}

	async function attach(send: boolean) {
		if (!bounds || exporting.current || draft.adding || gesture.current || (send && sendDisabled)) return;
		exporting.current = true; setSaving(true); setExportError("");
		try {
			const visible = measuredDrawingBounds(history.strokes);
			if (!visible) return;
			const png = await exportDrawing(history.strokes, visible);
			if (await draft.add([new File([png], "ban-ve.png", { type: "image/png" })])) onAdded(send);
		} catch { setExportError("Không xuất được bản vẽ. Hãy thử lại."); }
		finally { exporting.current = false; setSaving(false); }
	}

	return <HostDialog open aria-label="Vẽ nháp" onClose={() => { if (exporting.current) return "blocked"; onClose(); return "closed"; }}
		frame={<div className="fixed inset-0 flex h-dvh w-full flex-col overflow-hidden bg-background" />}>
		<div className="lh-wco-gutter lh-lights-gutter flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"
			onClickCapture={event => {
				if (event.detail > 0 && event.target instanceof Element && event.target.closest("button:not(:disabled)")) {
					canvas?.focus({ preventScroll: true });
				}
			}}>
			<h2 className="mr-2 text-sm font-semibold">Vẽ nháp</h2>
			<span>Bút</span>
			{colors.map(([name, ink]) => <button type="button" key={ink} aria-label={`Bút ${name.toLowerCase()}`} aria-pressed={!erase && !hand && color === ink} title={name} className="size-6 rounded-full border aria-pressed:ring-2 aria-pressed:ring-primary" style={{ backgroundColor: ink }} onClick={() => { setColor(ink); setErase(false); setHand(false); }} />)}
			<select aria-label="Cỡ bút" className="rounded border bg-background p-1" value={size} onChange={event => setSize(Number(event.currentTarget.value))}>
				{widths.map(([name, inkWidth]) => <option value={inkWidth} key={inkWidth}>{name}</option>)}
			</select>
			<Button type="button" variant={erase && !hand ? "secondary" : "ghost"} size="sm" aria-pressed={erase && !hand} onClick={() => { setErase(!erase || hand); setHand(false); }}>Tẩy</Button>
			<Button type="button" variant={hand ? "secondary" : "ghost"} size="sm" aria-pressed={hand} onClick={() => setHand(!hand)}><HandIcon />Kéo giấy</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.undo.length} onClick={() => update(value => editDrawing(value, "undo"))}><Undo2Icon />Hoàn tác</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.redo.length} onClick={() => update(value => editDrawing(value, "redo"))}><Redo2Icon />Làm lại</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.strokes.length} onClick={() => update(value => editDrawing(value, "clear"))}>Xóa hết</Button>
			<div className="flex items-center gap-1">
				<Button type="button" size="sm" variant="ghost" aria-label="Thu nhỏ" disabled={zoom <= 0.5} onClick={() => adjustZoom(1 / 1.25)}>−</Button>
				<Button type="button" size="sm" variant="outline" title="Vừa khung" aria-label="Đặt lại thu phóng" onClick={() => { if (!gesture.current) setView({ x: 0, y: 0, zoom: 1 }); }}>{Math.round(zoom * 100)}%</Button>
				<Button type="button" size="sm" variant="ghost" aria-label="Phóng to" disabled={zoom >= 3} onClick={() => adjustZoom(1.25)}>+</Button>
			</div>
		</div>
		<div className="relative min-h-0 flex-1">
			<canvas ref={setCanvas} aria-label="Bảng vẽ" tabIndex={0} className={"absolute inset-0 block size-full touch-none " + (hand ? "cursor-grab" : "cursor-crosshair")}
				onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
		</div>
		<div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2">
			{(exportError || draft.error) && <p role="alert" className="mr-auto text-xs text-destructive">{exportError || draft.error}</p>}
			<Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Đóng</Button>
			<Button type="button" variant="outline" disabled={blank || saving || draft.adding} onClick={() => void attach(false)}>Đính kèm</Button>
			<Button type="button" disabled={blank || saving || draft.adding || sendDisabled} onClick={() => void attach(true)}>Gửi</Button>
		</div>
	</HostDialog>;
}
