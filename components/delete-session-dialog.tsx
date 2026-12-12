"use client";

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import type { ChatDeleteMode, ChatListItem, FolderDeletionScope } from "@/src/core";

/** The graph-traces checkbox copy (owner, 2026-09-24 flow rework — was
 *  the delete-nodes option's body in the two-button design): the
 *  graph-touching consequence says so, shared-topic survival included.
 *  Exported pure for render pins: the copy is design, not implementation. */
export const TRACES_COPY = {
	testid: "delete-traces",
	checkbox: "delete-traces-checkbox",
	title: "Also remove its graph traces",
	body: "This session’s topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only this session created are removed entirely.",
};

export interface DeleteDialogCopy {
	label: string;
	testid: string;
	heading: string;
	body: string;
	traces: { title: string; body: string };
}

export const SESSION_DELETE_COPY: DeleteDialogCopy = {
	label: "Delete session",
	testid: "delete-session-dialog",
	heading: "Delete session?",
	body: "This permanently removes the session — its messages, background jobs, and extraction records. Everything it added to the graph stays unless you check below. This cannot be undone.",
	traces: TRACES_COPY,
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The folder Delete's wording (owner, 2026-11-18): the session dialog's
 *  shape, plural, saying what goes and where notes move. */
export function folderDeleteCopy(input: { sessions: number; subfolders: number; notes: number; parentName: string | null }): DeleteDialogCopy {
	const what = [count(input.sessions, "session", "sessions"), ...(input.subfolders ? [count(input.subfolders, "subfolder", "subfolders")] : [])].join(" and ");
	const notes = input.notes
		? ` ${count(input.notes, "imported notes file", "imported notes files")} inside ${input.notes === 1 ? "moves" : "move"} to ${input.parentName === null ? "the top level" : `“${input.parentName}”`}.`
		: "";
	return {
		label: "Delete folder",
		testid: "delete-folder-dialog",
		heading: "Delete folder?",
		body: `This permanently removes the folder and the ${what} inside — the sessions’ messages, background jobs, and extraction records. Everything they added to the graph stays unless you check below.${notes} This cannot be undone.`,
		traces: {
			title: "Also remove their graph traces",
			body: "These sessions’ topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only these sessions created are removed entirely.",
		},
	};
}

export function DeleteSessionDialog({ chat, onClose, onDeleted }: {
	chat: Pick<ChatListItem, "id" | "title"> | null;
	onClose: () => void;
	onDeleted: (id: string) => void;
}) {
	if (!chat) return null;
	return <MoveToTrashDialog key={chat.id} chat={chat} onClose={onClose} onDeleted={onDeleted} />;
}

function MoveToTrashDialog({ chat, onClose, onDeleted }: {
	chat: Pick<ChatListItem, "id" | "title">;
	onClose: () => void;
	onDeleted: (id: string) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const run = async () => {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			const response = await fetch(`/api/chats/${encodeURIComponent(chat.id)}`, { method: "DELETE" });
			if (!response.ok) {
				const data = await response.json().catch(() => null) as { error?: string } | null;
				throw new Error(typeof data?.error === "string" && data.error.trim() ? data.error : "Không chuyển được phiên vào thùng rác.");
			}
			onDeleted(chat.id);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Không chuyển được phiên vào thùng rác.");
			setBusy(false);
		}
	};

	return <HostDialog open aria-label="Chuyển vào thùng rác" onClose={() => {
		if (busy) return "blocked";
		onClose(); return "closed";
	}} backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<section data-testid="delete-session-dialog" className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl" />}>
		<h2 className="text-sm font-semibold">Chuyển phiên vào thùng rác?</h2>
		<p className="mt-1.5 text-sm">{chat.title}</p>
		<p className="mt-2 text-sm text-muted-foreground">Bạn có thể khôi phục phiên trong vòng 30 ngày.</p>
		{error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
		<div className="mt-4 flex justify-end gap-2">
			<Button data-testid="delete-cancel" variant="ghost" disabled={busy} onClick={onClose}>Hủy</Button>
			<Button data-testid="delete-confirm" variant="outline" disabled={busy} onClick={() => void run()}>
				{busy ? "Đang chuyển…" : "Chuyển vào thùng rác"}
			</Button>
		</div>
	</HostDialog>;
}

/** The dialog's pure body — exported for SSR pins (the settings-dialog /
 *  node-dialog body pattern). The wrapper owns state + effects + portal. */
export function DeleteSessionBody({
	chat,
	traces,
	busy,
	failure,
	onTraces,
	onClose,
	onRun,
	renderFrame,
	copy = SESSION_DELETE_COPY,
}: {
	chat: Pick<ChatListItem, "id" | "title">;
	/** The graph-traces checkbox — unchecked by default (preserve-graph). */
	traces: boolean;
	busy: boolean;
	failure: { code: string; error: string } | null;
	onTraces: (next: boolean) => void;
	onClose: () => void;
	onRun: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	/** The wording; the folder Delete reuses this exact surface. */
	copy?: DeleteDialogCopy;
}) {
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={copy.label}
			data-testid={copy.testid}
			onClick={(e) => e.stopPropagation()}
			className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl"
		>
			<h2 className="text-sm font-semibold text-destructive">{copy.heading}</h2>
			{/* The session name below the title in JetBrains Mono (owner,
			    2026-09-24): no code-block chrome — the font already says
			    code. Owner, 2026-10-13 polish: normal text-sm size (was
			    sized-up text-lg), still white. Same shape as the node
			    dialog. */}
			<div className="mt-1.5">
				<code data-testid="session-name-code" className="font-mono text-sm text-foreground">
					{chat.title}
				</code>
			</div>
			<p className="mt-2 text-sm text-muted-foreground">{copy.body}</p>
			<label
				data-testid={TRACES_COPY.testid}
				className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3"
			>
				<input
					type="checkbox"
					data-testid={TRACES_COPY.checkbox}
					checked={traces}
					onChange={(e) => onTraces(e.target.checked)}
					disabled={busy}
					className="mt-0.5 size-4 shrink-0 accent-primary"
				/>
				<span className="min-w-0">
					<span className="block text-sm text-foreground">{copy.traces.title}</span>
					<span className="mt-1 block text-xs text-muted-foreground">{copy.traces.body}</span>
				</span>
			</label>
			{failure && (
				<div
					role="alert"
					data-testid="delete-failure"
					className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs"
				>
					<span className="text-foreground">{failure.error}</span>
					<button
						type="button"
						data-testid="delete-retry"
						onClick={onRun}
						disabled={busy}
						className="ml-3 text-xs text-foreground underline-offset-2 hover:underline disabled:opacity-40"
					>
						Try again
					</button>
				</div>
			)}
			{/* The node dialog's exact bottom row: quiet Cancel, destructive
			    red Delete (border + text, fill on hover — the app's
			    established destructive pair). */}
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					data-testid="delete-cancel"
					onClick={onClose}
					disabled={busy}
					className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
				>
					Cancel
				</button>
				<button
					type="button"
					data-testid="delete-confirm"
					onClick={onRun}
					disabled={busy}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
				>
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
/** The sidebar's folder Delete, on the session dialog's surface: the same
 *  unchecked traces box, the same retryable-failure line. */
export function DeleteFolderDialog({
	folder,
	onClose,
	onDeleted,
	onStale,
}: {
	folder: { id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null;
	onStale: (message: string) => void;
	onClose: () => void;
	onDeleted: (result: { deletedChatIds: string[]; graphRevision: number }) => void;
}) {
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<{ code: string; error: string } | null>(null);
	useEffect(() => {
		if (!folder) {
			setTraces(false);
			setBusy(false);
			setFailure(null);
		}
	}, [folder]);

	const run = async () => {
		if (!folder || busy) return;
		const mode: ChatDeleteMode = traces ? "delete-nodes" : "preserve-graph";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/graph/sources/folders/${encodeURIComponent(folder.id)}?mode=${mode}`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(folder.scope),
			});
			const body = (await res.json()) as { error?: string; code?: string; graphRevision?: number; deletedChatIds?: string[] };
			if (body.code === "folder_scope_changed" || body.code === "not_found") {
				onStale(body.error ?? "This folder changed. Nothing was deleted.");
				return;
			}
			if (!res.ok) {
				setFailure({ code: body.code ?? "error", error: body.error ?? `Delete failed (${res.status})` });
				setBusy(false);
				return;
			}
			onDeleted({ deletedChatIds: body.deletedChatIds ?? [], graphRevision: body.graphRevision ?? 0 });
		} catch {
			setFailure({ code: "network", error: "Delete failed — network error. Try again." });
			setBusy(false);
		}
	};

	if (!folder) return null;
	return <DeleteSessionBody
				chat={{ id: folder.id, title: folder.name }}
				copy={folder.copy}
				traces={traces}
				busy={busy}
				failure={failure}
				onTraces={(next) => setTraces(next)}
				onClose={onClose}
				onRun={() => void run()}
				renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
					if (busy) return "blocked";
					onClose(); return "closed";
				}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>}
			/>;
}
