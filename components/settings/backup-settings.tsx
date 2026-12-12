"use client";

import { useEffect, useId, useRef, useState } from "react";
import { FolderOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HostDialog } from "@/components/host-dialog";
import { backupSettings, type BackupSettings as Config } from "@/src/core";
import { SettingsGroup, SettingsRow, Toggle } from "./controls.tsx";

interface BackupStatus {
	settings: Config;
	snapshots: string[];
	directoryAvailable: boolean;
	running: boolean;
}

const FIELD = "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs";
const GENERIC_ERROR = "Không thể hoàn tất thao tác sao lưu. Hãy thử lại.";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, { ...init, cache: "no-store" });
	const data = await response.json().catch(() => null);
	if (!response.ok || !data || typeof data !== "object" || Array.isArray(data)) {
		throw new Error(typeof data?.error === "string" && data.error.trim() ? data.error : GENERIC_ERROR);
	}
	return data as T;
}

function displayDate(iso: string) {
	return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

export function BackupSettings({ initial }: { initial?: Config }) {
	const [draft, setDraft] = useState(() => backupSettings(initial));
	const [status, setStatus] = useState<BackupStatus>();
	const [pickerAvailable, setPickerAvailable] = useState(false);
	const [pending, setPending] = useState("");
	const [message, setMessage] = useState("");
	const [error, setError] = useState("");
	const [selection, setSelection] = useState<string | File | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const edited = useRef(false);
	const confirmTitle = useId();
	const directoryLabel = useId();
	const saved = status?.settings ?? backupSettings(initial);
	const dirty = draft.directory !== saved.directory || draft.enabled !== saved.enabled || draft.maxSnapshots !== saved.maxSnapshots;
	const busy = Boolean(pending);

	useEffect(() => {
		setPickerAvailable(Boolean(window.lh?.chooseAttachmentFolder));
		let live = true;
		void request<BackupStatus>("/api/backup/status").then((next) => {
			if (!live) return;
			setStatus(next);
			if (!edited.current) setDraft(next.settings);
		}).catch(() => {
			if (live) setError("Không tải được danh sách bản sao lưu.");
		});
		return () => { live = false; };
	}, []);

	useEffect(() => {
		if (!status?.running) return;
		const timer = window.setInterval(() => {
			void request<BackupStatus>("/api/backup/status").then(setStatus).catch(() => undefined);
		}, 2_000);
		return () => window.clearInterval(timer);
	}, [status?.running]);

	function updateDirectory(directory: string) {
		edited.current = true;
		setDraft((previous) => ({ ...previous, directory, enabled: Boolean(directory.trim()) && previous.enabled }));
	}

	async function act(label: string, operation: () => Promise<void>) {
		setPending(label);
		setError("");
		setMessage("");
		try { await operation(); }
		catch (failure) { setError(failure instanceof Error ? failure.message : GENERIC_ERROR); }
		finally { setPending(""); }
	}

	async function save() {
		const next = await request<Config>("/api/backup/status", {
			method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
		});
		setDraft(next);
		setStatus(await request<BackupStatus>("/api/backup/status"));
		setMessage("Đã lưu cài đặt sao lưu.");
	}

	async function run() {
		try {
			const result = await request<{ snapshot: string; warning: string | null }>("/api/backup/run", { method: "POST" });
			setMessage(result.warning ?? "Đã tạo bản sao lưu.");
		} finally {
			const next = await request<BackupStatus>("/api/backup/status").catch(() => undefined);
			if (next) setStatus(next);
		}
	}

	async function restore() {
		if (!selection) return;
		const fromFolder = typeof selection === "string";
		const result = await request<{ restoredFiles: number }>("/api/backup/restore", {
			method: "POST",
			headers: { "Content-Type": fromFolder ? "application/json" : "application/zip" },
			body: fromFolder ? JSON.stringify({ snapshot: selection }) : selection,
		});
		setSelection(null);
		setMessage(`Đã khôi phục ${result.restoredFiles} tệp. Đang tải lại dữ liệu…`);
		window.setTimeout(() => window.location.assign("/"), 900);
	}

	const retention = [...new Set([1, 3, 7, 14, 30, draft.maxSnapshots])].sort((a, b) => a - b);
	const remoteBusy = status?.running === true;
	return <SettingsGroup label="Sao lưu & Khôi phục" testid="backup-settings">
		<label htmlFor={directoryLabel} className="text-sm">Thư mục sao lưu</label>
		<div className="flex flex-wrap items-center gap-2">
			<input id={directoryLabel} className={`${FIELD} flex-1`} value={draft.directory} disabled={busy}
				onChange={(event) => updateDirectory(event.target.value)} />
			{pickerAvailable && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
				void act("Đang chọn thư mục…", async () => {
					const directory = await window.lh?.chooseAttachmentFolder?.();
					if (directory) updateDirectory(directory);
				});
			}}><FolderOpenIcon aria-hidden />Chọn thư mục</Button>}
		</div>
		<p className="text-xs text-muted-foreground">Chọn thư mục đồng bộ Google Drive for Desktop hoặc OneDrive để tự động sao lưu lên mây (không bao gồm API key).</p>
		<SettingsRow label="Tự động sao lưu hằng ngày">
			<Toggle label="Tự động sao lưu hằng ngày" checked={draft.enabled} disabled={busy || !draft.directory.trim()}
				onChange={(enabled) => {
					edited.current = true;
					setDraft((previous) => ({ ...previous, enabled }));
				}} />
		</SettingsRow>
		<SettingsRow label="Số bản sao lưu giữ lại">
			<select aria-label="Số bản sao lưu giữ lại" className={FIELD} value={draft.maxSnapshots} disabled={busy}
				onChange={(event) => {
					edited.current = true;
					setDraft((previous) => ({ ...previous, maxSnapshots: Number(event.target.value) }));
				}}>
				{retention.map((count) => <option key={count} value={count}>{count} bản</option>)}
			</select>
		</SettingsRow>
		<div className="flex flex-wrap gap-2">
			<Button type="button" size="sm" variant="outline" disabled={!dirty || busy}
				onClick={() => void act("Đang lưu cài đặt…", save)}>Lưu cài đặt</Button>
			<Button type="button" size="sm" disabled={dirty || !saved.directory || busy || remoteBusy}
				onClick={() => void act("Đang sao lưu…", run)}>Sao lưu ngay</Button>
			<Button type="button" size="sm" variant="outline" disabled={busy || remoteBusy}
				onClick={() => input.current?.click()}>Khôi phục từ .zip</Button>
			<input ref={input} data-testid="backup-upload" hidden type="file" accept=".zip,application/zip" onChange={(event) => {
				setError("");
				setSelection(event.currentTarget.files?.[0] ?? null);
				event.currentTarget.value = "";
			}} />
		</div>
		<p className="text-xs text-muted-foreground">{saved.lastBackupAt ? `Sao lưu gần nhất: ${displayDate(saved.lastBackupAt)}` : "Chưa có lần sao lưu nào."}</p>
		{status && saved.directory && !status.directoryAvailable && <p className="text-xs text-muted-foreground">Thư mục sao lưu hiện không truy cập được.</p>}
		{(error || saved.lastBackupError) && <p role="alert" className="text-xs text-destructive">{error || saved.lastBackupError}</p>}
		{(pending || message) && <p role="status" className="text-xs text-muted-foreground">{pending || message}</p>}
		{Boolean(status?.snapshots.length) && <ul aria-label="Các bản sao lưu" className="max-h-40 overflow-y-auto">
			{status?.snapshots.map((snapshot) => <li key={snapshot} className="flex flex-wrap items-center justify-between gap-2 border-t py-1 text-xs">
				<span className="break-all">{snapshot}</span>
				<Button type="button" size="xs" variant="ghost" disabled={busy || remoteBusy || dirty} onClick={() => {
					setError("");
					setSelection(snapshot);
				}}>Khôi phục</Button>
			</li>)}
		</ul>}
		{selection && <HostDialog open aria-labelledby={confirmTitle} onClose={() => {
			if (busy) return "blocked";
			setSelection(null);
			return "closed";
		}} backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
			frame={<div className="mx-4 w-full max-w-sm rounded-xl border bg-popover p-5 text-popover-foreground" />}>
			<h3 id={confirmTitle} className="text-sm font-medium">Khôi phục bản sao lưu?</h3>
			<p className="mt-2 text-sm text-muted-foreground">Dữ liệu học tập hiện tại sẽ được thay bằng bản đã chọn. Elnope sẽ lưu một bản cứu hộ trên máy trước khi khôi phục.</p>
			<p className="mt-2 break-all text-xs">{typeof selection === "string" ? selection : selection.name}</p>
			{pending && <p role="status" className="mt-2 text-xs">{pending}</p>}
			{error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
			<div className="mt-4 flex justify-end gap-2">
				<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setSelection(null)}>Hủy</Button>
				<Button type="button" size="sm" disabled={busy} onClick={() => void act("Đang khôi phục…", restore)}>Khôi phục dữ liệu</Button>
			</div>
		</HostDialog>}
	</SettingsGroup>;
}
