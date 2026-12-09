"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DumbbellIcon, Loader2Icon, RotateCwIcon, XIcon } from "lucide-react";
import { MISTAKE_ERROR_TYPES, type MistakeListItem } from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HostDialog } from "@/components/host-dialog";
import { SetupDialog } from "@/components/setup-dialog";
import { selectedModelUnavailable, strongKeyless, useModelSetup } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";
import { UNASSIGNED_SUBJECT } from "@/components/subject-controls";
import { useSubjects } from "@/components/subject-snapshot";
import { changeMistake, refreshMistakes, scanOlderSessions, useMistakes } from "@/components/mistakes-snapshot";
import { MistakeCard, MISTAKE_ERROR_LABELS } from "@/components/mistake-card";
import { cn } from "@/lib/utils";

const EMPTY_MISTAKES: readonly MistakeListItem[] = [];
const STATUS_LABELS = { open: "Cần sửa", resolved: "Đã khắc phục" } as const;
const selectClass = "h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs text-foreground";
type Notice = { text: string; progress?: boolean; error?: boolean };
type Scope = string | null | undefined;

function normalizedSearch(text: string) {
	return text.toLocaleLowerCase("vi").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

function FilterPill({ active, label, count, onClick }: {
	active: boolean; label: string; count?: number; onClick: () => void;
}) {
	return (
		<button type="button" aria-pressed={active} onClick={onClick}
			className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
				active ? "border-primary/35 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground")}>
			<span>{label}</span>
			{count !== undefined && <span className="tabular-nums text-muted-foreground">({count})</span>}
		</button>
	);
}

export function MistakesScreen({ initialConfigured }: { initialConfigured: boolean }) {
	const router = useRouter();
	const { data, failed } = useMistakes();
	const subjects = useSubjects();
	const { configured, catalog, zeroKeys } = useModelSetup(initialConfigured);
	const [subjectFilter, setSubjectFilter] = useState<Scope>();
	const [status, setStatus] = useState<MistakeListItem["status"]>("open");
	const [query, setQuery] = useState("");
	const deferredQuery = useDeferredValue(query);
	const [errorType, setErrorType] = useState("");
	const [sort, setSort] = useState("latest");
	const [setupOpen, setSetupOpen] = useState(false);
	const [notice, setNotice] = useState<Notice>();
	const [drilling, setDrilling] = useState(false);
	const [scanning, setScanning] = useState(false);
	const [mutating, setMutating] = useState<string>();
	const [deleting, setDeleting] = useState<MistakeListItem>();
	const [deleteError, setDeleteError] = useState("");
	const starting = useRef(false);
	const runningMutation = useRef(false);
	const starter = useRef(new SessionStarter());

	const names = useMemo(() => new Map(subjects.map((subject) => [subject.id, subject.name])), [subjects]);
	const scope = typeof subjectFilter === "string" && !names.has(subjectFilter) ? undefined : subjectFilter;
	const all = data?.mistakes ?? EMPTY_MISTAKES;
	const scoped = useMemo(() => scope === undefined ? all : all.filter((item) => item.subjectId === scope), [all, scope]);
	const open = useMemo(() => scoped.filter((item) => item.status === "open"), [scoped]);
	const unassignedOpen = useMemo(() => all.filter((item) => item.status === "open" && item.subjectId === null).length, [all]);
	const visible = useMemo(() => {
		const words = normalizedSearch(deferredQuery.trim()).split(/\s+/).filter(Boolean);
		const matches = scoped.filter((item) => {
			if (item.status !== status || (errorType && item.errorType !== errorType)) return false;
			if (!words.length) return true;
			const text = normalizedSearch(`${item.question} ${item.topic} ${item.rule} ${item.coreGap}`);
			return words.every((word) => text.includes(word));
		});
		return matches.sort((a, b) => (sort === "repeats" ? b.repeatCount - a.repeatCount : 0) || b.createdAt.localeCompare(a.createdAt));
	}, [scoped, status, errorType, sort, deferredQuery]);

	useEffect(() => {
		if (!notice || notice.progress) return;
		const timer = window.setTimeout(() => setNotice(undefined), 6500);
		return () => window.clearTimeout(timer);
	}, [notice]);

	const scan = async () => {
		if (scanning) return;
		setScanning(true);
		setNotice({ progress: true, text: "Đang quét các phiên cũ…" });
		try {
			const result = await scanOlderSessions();
			const added = `Đã thêm ${result.created} lỗi mới.`;
			const needsSetup = result.code === "models_not_configured" || result.code === "provider_key_missing";
			setNotice(result.ok ? { text: added } : {
				error: true, text: `${needsSetup ? "Hãy kiểm tra cấu hình model trích xuất." : "Quét phiên chưa hoàn tất."} ${added}`,
			});
		} catch {
			setNotice({ error: true, text: "Chưa quét được các phiên cũ. Hãy thử lại." });
		} finally {
			setScanning(false);
		}
	};

	const drill = useCallback(async (ids: readonly string[], title: string, subjectId?: string) => {
		if (!ids.length || starting.current) return;
		const strong = catalog?.slots.strong?.model;
		const selected = strong ? `${strong.provider}:${strong.id}` : undefined;
		if (!configured || zeroKeys || strongKeyless(catalog) || selectedModelUnavailable(catalog, selected)) {
			setSetupOpen(true);
			return;
		}
		starting.current = true;
		setDrilling(true);
		try {
			const href = await starter.current.start({ title, kind: "practice", studyMode: "fast", mistakeIds: ids,
				...(subjectId === undefined ? {} : { subjectId }) }, fetch, JSON.stringify(catalog?.slots.strong));
			router.push(href);
		} catch {
			setNotice({ error: true, text: "Chưa mở được phiên luyện. Hãy thử lại." });
			void refreshMistakes(true);
		} finally {
			starting.current = false;
			setDrilling(false);
		}
	}, [catalog, configured, zeroKeys, router]);

	const drillOne = useCallback((item: MistakeListItem) => void drill([item.id], `Luyện lại lỗi: ${item.topic || "bài đã làm"}`), [drill]);
	const drillScope = () => {
		const name = typeof scope === "string" ? names.get(scope) : undefined;
		void drill(open.map(({ id }) => id), name ? `Ôn dồn lỗi: ${name}` : "Ôn dồn lỗi trong Sổ lỗi", scope ?? undefined);
	};
	const update = useCallback(async (item: MistakeListItem, remove = false) => {
		if (runningMutation.current) return;
		runningMutation.current = true;
		setMutating(item.id);
		try {
			await changeMistake(item.id, remove ? undefined : { status: item.status === "open" ? "resolved" : "open" });
			if (remove) setDeleting(undefined);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Thao tác chưa thành công.";
			if (remove) setDeleteError(message);
			else setNotice({ error: true, text: message });
		} finally {
			runningMutation.current = false;
			setMutating(undefined);
		}
	}, []);
	const toggle = useCallback((item: MistakeListItem) => void update(item), [update]);
	const confirmDelete = useCallback((item: MistakeListItem) => {
		setDeleteError("");
		setDeleting(item);
	}, []);

	return (
		<div className="flex h-dvh min-w-0 flex-col">
			<TopBar><h1 className="font-title text-3xl tracking-tight">Sổ lỗi</h1></TopBar>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-5 sm:px-6">
					<div role="group" aria-label="Lọc theo môn học" className="flex flex-wrap items-center gap-1.5">
						<FilterPill active={scope === undefined} label="Tất cả" count={data?.counts.open} onClick={() => setSubjectFilter(undefined)} />
						{subjects.map(({ id, name }) => <FilterPill key={id} active={scope === id} label={name}
							count={data ? data.counts.openBySubject[id] ?? 0 : undefined} onClick={() => setSubjectFilter(id)} />)}
						<FilterPill active={scope === null} label={UNASSIGNED_SUBJECT} count={data ? unassignedOpen : undefined} onClick={() => setSubjectFilter(null)} />
					</div>

					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
						<div role="group" aria-label="Trạng thái lỗi" className="flex flex-wrap items-center gap-1">
							{(["open", "resolved"] as const).map((value) => (
								<Button key={value} type="button" size="sm" variant="ghost" aria-pressed={status === value}
									className={cn("text-muted-foreground", status === value && "bg-accent text-foreground")} onClick={() => setStatus(value)}>
									{STATUS_LABELS[value]}{data ? ` (${value === "open" ? open.length : scoped.length - open.length})` : ""}
								</Button>
							))}
						</div>
						<div className="ml-auto flex flex-wrap items-center gap-2">
							<Button type="button" size="sm" variant="outline" disabled={scanning} onClick={() => void scan()}>
								{scanning ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <RotateCwIcon aria-hidden="true" />}Quét phiên cũ
							</Button>
							<Button type="button" size="sm" disabled={drilling || !open.length} onClick={drillScope}>
								<DumbbellIcon aria-hidden="true" />Ôn dồn lỗi môn này ({open.length})
							</Button>
						</div>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						<Input type="search" value={query} onChange={(event) => setQuery(event.currentTarget.value)}
							aria-label="Tìm câu hỏi, chủ đề, quy tắc" placeholder="Tìm câu hỏi, chủ đề, quy tắc..."
							className="h-8 min-w-44 flex-1 text-sm" />
						<select aria-label="Dạng lỗi" value={errorType} onChange={(event) => setErrorType(event.currentTarget.value)} className={selectClass}>
							<option value="">Dạng lỗi</option>
							{MISTAKE_ERROR_TYPES.map((type) => <option key={type} value={type}>{MISTAKE_ERROR_LABELS[type]}</option>)}
						</select>
						<label className="flex items-center gap-1.5 text-xs text-muted-foreground">Sắp xếp
							<select value={sort} onChange={(event) => setSort(event.currentTarget.value)} className={selectClass}>
								<option value="latest">Mới nhất</option>
								<option value="repeats">Sai nhiều nhất</option>
							</select>
						</label>
					</div>

					{failed && <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
						<span>Chưa tải được Sổ lỗi.</span>
						<Button type="button" size="xs" variant="outline" onClick={() => void refreshMistakes(true)}>Thử lại</Button>
					</div>}
					{!data && !failed && <p role="status" className="py-8 text-center text-sm text-muted-foreground">Đang tải Sổ lỗi…</p>}
					{data && !visible.length && <p className="py-8 text-center text-sm text-muted-foreground">
						{query.trim() || errorType ? "Không có lỗi khớp bộ lọc." : status === "open" ? "Chưa có lỗi cần sửa." : "Chưa có lỗi đã khắc phục."}
					</p>}
					{visible.map((item) => <MistakeCard key={item.id} item={item}
						subject={item.subjectId ? names.get(item.subjectId) ?? UNASSIGNED_SUBJECT : UNASSIGNED_SUBJECT}
						busy={mutating === item.id} drilling={drilling}
						onDrill={drillOne} onToggle={toggle} onDelete={confirmDelete} />)}
				</div>
			</div>
			{notice && <div className="fixed bottom-4 right-4 z-50 flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg">
				{notice.progress && <Loader2Icon className="size-4 shrink-0 animate-spin" aria-hidden="true" />}
				<span role={notice.error ? "alert" : "status"}>{notice.text}</span>
				{!notice.progress && <Button type="button" variant="ghost" size="icon-xs" aria-label="Đóng thông báo" onClick={() => setNotice(undefined)}>
					<XIcon aria-hidden="true" />
				</Button>}
			</div>}
			<HostDialog open={!!deleting} aria-label="Xóa lỗi" onClose={() => {
				if (mutating) return "blocked";
				setDeleting(undefined);
				return "closed";
			}}
				backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
				frame={<section className="lh-no-drag grid w-[min(28rem,calc(100vw-2rem))] gap-3 rounded-xl border bg-card p-4 shadow-xl" />}>
				<h2 className="font-medium">Xóa lỗi này khỏi Sổ lỗi?</h2>
				<p className="text-sm text-muted-foreground">Lịch sử phiên gốc vẫn được giữ lại.</p>
				{deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
				<div className="flex justify-end gap-2">
					<Button type="button" size="sm" variant="outline" disabled={!!mutating} onClick={() => setDeleting(undefined)}>Hủy</Button>
					<Button type="button" size="sm" variant="destructive" disabled={!!mutating} onClick={() => deleting && void update(deleting, true)}>Xóa lỗi</Button>
				</div>
			</HostDialog>
			<SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />
		</div>
	);
}
