"use client";

import { Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TrashedChatSummary } from "@/src/core";
import { refreshGraphSnapshots } from "@/components/graph-snapshots";
import { HostDialog } from "@/components/host-dialog";
import { useServerEvent } from "@/components/server-events";
import { Button } from "@/components/ui/button";

const base = "/api/chats/trash";
const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" });

export function ChatTrash({ onRestore, refreshKey = 0 }: { onRestore: () => void; refreshKey?: number }) {
	const [chats, setChats] = useState<TrashedChatSummary[]>([]);
	const [open, setOpen] = useState(false);
	const [confirm, setConfirm] = useState<"all" | TrashedChatSummary>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const revision = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++revision.current;
		try {
			const response = await fetch(base, { cache: "no-store" });
			if (!response.ok) throw new Error();
			const result = await response.json() as { chats: TrashedChatSummary[] };
			if (request === revision.current && Array.isArray(result.chats)) setChats(result.chats);
		} catch { /* keep the last good list */ }
	}, []);
	useEffect(() => { void refresh(); }, [refresh, refreshKey]);
	useServerEvent("chats-changed", () => { void refresh(); });

	const run = async (action: "restore" | "delete", id?: string) => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const item = id ? `${base}/${encodeURIComponent(id)}` : base;
			const response = await fetch(action === "restore" ? `${item}/restore` : item, { method: action === "restore" ? "POST" : "DELETE" });
			if (!response.ok) {
				const result = await response.json().catch(() => ({})) as { error?: string };
				throw new Error(result.error || "Không thực hiện được thao tác. Hãy thử lại.");
			}
			revision.current++;
			setChats((previous) => id ? previous.filter((chat) => chat.id !== id) : []);
			setConfirm(undefined);
			if (action === "restore") {
				onRestore();
				void refreshGraphSnapshots();
			}
			void refresh();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Không thực hiện được thao tác. Hãy thử lại.");
		} finally { setBusy(false); }
	};
	const close = () => { setOpen(false); setConfirm(undefined); setError(""); };
	return <>
		<button type="button" aria-haspopup="dialog" onClick={() => { setOpen(true); void refresh(); }}
			className="lh-no-drag flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
			<Trash2Icon aria-hidden className="size-3" /> Thùng rác{chats.length > 0 && <span className="tabular-nums">({chats.length})</span>}
		</button>
		<HostDialog open={open} aria-label="Thùng rác" onClose={() => {
			if (busy) return "blocked";
			if (confirm) { setConfirm(undefined); setError(""); return "handled-without-close"; }
			close(); return "closed";
		}} backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
			frame={<section className="lh-no-drag grid max-h-[80dvh] w-[min(36rem,calc(100vw-2rem))] gap-3 overflow-auto rounded-xl border bg-card p-4 shadow-xl" />}>
			<h2 className="font-medium">Thùng rác</h2>
			{confirm ? <>
				<p className="text-sm">{confirm === "all" ? "Xóa vĩnh viễn mọi phiên trong thùng rác?" : `Xóa vĩnh viễn “${confirm.title}”?`}</p>
				<div className="flex justify-end gap-2">
					<Button variant="ghost" disabled={busy} onClick={() => { setConfirm(undefined); setError(""); }}>Hủy</Button>
					<Button variant="destructive" disabled={busy} onClick={() => void run("delete", confirm === "all" ? undefined : confirm.id)}>Xóa vĩnh viễn</Button>
				</div>
			</> : <>
				<p className="text-sm text-muted-foreground">{chats.length ? "Phiên được giữ trong 30 ngày kể từ lúc xóa." : "Thùng rác trống."}</p>
				<ul className="grid gap-2">
					{chats.map((chat) => <li key={chat.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm" title={chat.title}>{chat.title}</p>
							<div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
								{chat.subjectName && <span className="rounded border px-1.5">{chat.subjectName}</span>}
								<time dateTime={chat.deletedAt}>{date.format(new Date(chat.deletedAt))}</time>
							</div>
						</div>
						<Button size="sm" variant="outline" disabled={busy} onClick={() => void run("restore", chat.id)}>Khôi phục</Button>
						<Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => { setConfirm(chat); setError(""); }}>Xóa vĩnh viễn</Button>
					</li>)}
				</ul>
				<div className="flex flex-wrap justify-end gap-2">
					{chats.length > 0 && <Button variant="ghost" className="text-destructive" disabled={busy} onClick={() => { setConfirm("all"); setError(""); }}>Dọn sạch thùng rác</Button>}
					<Button variant="outline" disabled={busy} onClick={close}>Đóng</Button>
				</div>
			</>}
			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		</HostDialog>
	</>;
}
