"use client";

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { PenLineIcon, Redo2Icon, Undo2Icon, XIcon } from "lucide-react";
import { Button } from "./ui/button";
import { HostDialog } from "./host-dialog";
import { editDrawing, emptyDrawing, hasVisibleInk, type DrawStroke } from "./visual-input-state";
import type { ImageDraft } from "./use-image-draft";

const paper = "#171b24";
const colors = [["Trắng", "#f7fbff"], ["Vàng", "#ffe27a"], ["Xanh", "#7af1ec"], ["Hồng", "#ff91ba"]] as const;
const widths = [["Mảnh", 3], ["Vừa", 6], ["Đậm", 10]] as const;
const width = 960, height = 600;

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
		<Button type="button" variant="ghost" className="h-9 shrink-0 gap-1 px-2" aria-label="Vẽ nháp" title="Vẽ nháp" onClick={() => setOpen(true)}><PenLineIcon className="size-4" />Vẽ</Button>
		{open && <DrawingBoard draft={draft} sendDisabled={sendDisabled} onClose={() => setOpen(false)} onAdded={send => {
			setSendAfterClose(send);
			setOpen(false);
		}} />}
	</>;
}

function DrawingBoard({ draft, sendDisabled, onClose, onAdded }: { draft: ImageDraft; sendDisabled: boolean; onClose(): void; onAdded(send: boolean): void }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const ink = useRef<HTMLCanvasElement>(null);
	const pointer = useRef<{ id: number; stroke: DrawStroke } | null>(null);
	const frame = useRef(0);
	const [history, update] = useState(emptyDrawing);
	const [color, setColor] = useState<string>(colors[0][1]);
	const [size, setSize] = useState<number>(widths[1][1]);
	const [erase, setErase] = useState(false);
	const [blank, setBlank] = useState(true);
	const [saving, setSaving] = useState(false);
	const [exportError, setExportError] = useState("");
	const exporting = useRef(false);
	const render = (measure: boolean) => {
		const out = canvas.current, layer = ink.current;
		const ctx = out?.getContext("2d", { alpha: false }), strokes = layer?.getContext("2d", { willReadFrequently: true });
		if (!out || !layer || !ctx || !strokes) return;
		strokes.clearRect(0, 0, width, height);
		for (const stroke of history.strokes) paintStroke(strokes, stroke);
		if (pointer.current) paintStroke(strokes, pointer.current.stroke);
		ctx.fillStyle = paper;
		ctx.fillRect(0, 0, out.width, out.height);
		ctx.drawImage(layer, 0, 0);
		if (measure) setBlank(!hasVisibleInk(strokes.getImageData(0, 0, layer.width, layer.height).data));
	};
	useLayoutEffect(() => {
		const out = canvas.current;
		if (!out) return;
		const dpr = Math.min(devicePixelRatio || 1, 2);
		if (!ink.current) {
			ink.current = document.createElement("canvas");
			ink.current.width = out.width = width * dpr;
			ink.current.height = out.height = height * dpr;
			ink.current.getContext("2d", { willReadFrequently: true })?.scale(dpr, dpr);
		}
		render(true);
		return () => cancelAnimationFrame(frame.current);
	});
	const point = (event: { clientX: number; clientY: number }, rect: DOMRect) => ({ x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height });
	function move(event: PointerEvent<HTMLCanvasElement>) {
		if (pointer.current?.id !== event.pointerId) return;
		const rect = event.currentTarget.getBoundingClientRect();
		const events = event.nativeEvent.getCoalescedEvents?.();
		for (const sample of events?.length ? events : [event]) pointer.current.stroke.points.push(point(sample, rect));
		cancelAnimationFrame(frame.current);
		frame.current = requestAnimationFrame(() => render(false));
	}
	function finish(event: PointerEvent<HTMLCanvasElement>) {
		const current = pointer.current;
		if (!current || current.id !== event.pointerId) return;
		pointer.current = null;
		cancelAnimationFrame(frame.current);
		update(value => editDrawing(value, current.stroke));
	}
	async function attach(send: boolean) {
		if (blank || exporting.current || draft.adding || pointer.current || (send && sendDisabled)) return;
		const out = canvas.current;
		if (!out) return;
		exporting.current = true; setSaving(true); setExportError("");
		try {
			const png = await new Promise<Blob | null>(resolve => out.toBlob(resolve, "image/png"));
			if (!png) throw new Error();
			if (await draft.add([new File([png], "ban-ve.png", { type: "image/png" })])) onAdded(send);
		} catch { setExportError("Không xuất được bản vẽ. Hãy thử lại."); }
		finally { exporting.current = false; setSaving(false); }
	}
	return <HostDialog open aria-label="Vẽ nháp" onClose={() => { if (exporting.current) return "blocked"; onClose(); return "closed"; }}
		frame={<div className="w-[min(94vw,64rem)] rounded-xl border bg-background p-3 shadow-xl" />}>
		<h2 className="mb-2 text-sm font-semibold">Vẽ nháp</h2>
		<div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
			<span>Bút</span>
			{colors.map(([name, ink]) => <button type="button" key={ink} aria-label={`Bút ${name.toLowerCase()}`} aria-pressed={!erase && color === ink} title={name} className="size-6 rounded-full border aria-pressed:ring-2 aria-pressed:ring-primary" style={{ backgroundColor: ink }} onClick={() => { setColor(ink); setErase(false); }} />)}
			<select aria-label="Cỡ bút" className="rounded border bg-background p-1" value={size} onChange={event => setSize(Number(event.currentTarget.value))}>
				{widths.map(([name, inkWidth]) => <option value={inkWidth} key={inkWidth}>{name}</option>)}
			</select>
			<Button type="button" variant={erase ? "secondary" : "ghost"} size="sm" aria-pressed={erase} onClick={() => setErase(!erase)}>Tẩy</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.undo.length} onClick={() => update(value => editDrawing(value, "undo"))}><Undo2Icon />Hoàn tác</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.redo.length} onClick={() => update(value => editDrawing(value, "redo"))}><Redo2Icon />Làm lại</Button>
			<Button type="button" variant="ghost" size="sm" disabled={!history.strokes.length} onClick={() => update(value => editDrawing(value, "clear"))}>Xóa hết</Button>
		</div>
		<canvas ref={canvas} aria-label="Bảng vẽ" className="mx-auto block aspect-[8/5] max-h-[64dvh] max-w-full touch-none rounded-lg bg-[#171b24]" style={{ width: "min(100%, 102.4dvh)" }}
			onPointerDown={event => {
				if (pointer.current || exporting.current || event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				pointer.current = { id: event.pointerId, stroke: { color, erase, width: erase ? 26 : size, points: [point(event, event.currentTarget.getBoundingClientRect())] } };
				render(false);
			}} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
		{(exportError || draft.error) && <p role="alert" className="mt-2 text-xs text-destructive">{exportError || draft.error}</p>}
		<div className="mt-3 flex flex-wrap justify-end gap-2">
			<Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Đóng</Button>
			<Button type="button" variant="outline" disabled={blank || saving || draft.adding} onClick={() => void attach(false)}>Đính kèm</Button>
			<Button type="button" disabled={blank || saving || draft.adding || sendDisabled} onClick={() => void attach(true)}>Gửi</Button>
		</div>
	</HostDialog>;
}
