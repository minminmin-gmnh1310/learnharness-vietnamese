"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { resolveAgentRoute, resolveStudyMode, STUDY_ROLE_EFFORTS, type ChatRecord, type ChatSettings, type ModelCatalogEntry, type ModelCatalogResponse, type RoutingReasoningEffort, type StudyMode, type StudyAgentRole, type StudyModelSlot } from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList, ThinkingMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInputShortcutScopeEligible } from "@/components/plugin-input-focus";
import { ModelPickerPill } from "@/components/model-picker-pill";
import { StudyModeSelect } from "@/components/study-mode-control";
import { Hint } from "@/components/ui/hint";
import { notifySettingsSaved } from "@/components/settings-signal";
import { useModelCatalog } from "@/components/model-catalog";
export { useModelCatalog } from "@/components/model-catalog";
import { THINKING_LABEL } from "@/components/thinking-default";

/** provider:id → known contextWindow over the cached catalog, mirroring
 * the server's catalogContextLimits join. CLI aliases have no global
 * denominator: the stats bar uses that session's actual CLI report instead.
 * Missing limits always render usage-only, without a hardcoded fallback. */
export function catalogLimits(catalog: Pick<ModelCatalogResponse, "models">): Map<string, number> {
	return new Map(catalog.models.flatMap((m) => m.contextWindow === null ? [] : [[`${m.provider}:${m.id}`, m.contextWindow] as const]));
}

/** Drafts edit the selected role's default. Open sessions can pin their own model and effort. */
export function ModelControl({ chatId, onModelChange, mode, role }: {
	chatId?: string;
	onModelChange?: (model: string | undefined) => void;
	mode?: StudyMode;
	role?: Exclude<StudyAgentRole, "background">;
}) {
	const { catalog, refresh } = useModelCatalog();
	const [session, setSession] = useState<{ settings?: ChatSettings; kind?: string }>();
	const [open, setOpen] = useState<"model" | "thinking" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [savingSession, setSavingSession] = useState(false);
	const savingSessionRef = useRef(false);
	const sessionVersion = useRef(0);
	const containerRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

	const readRecord = useCallback(() => {
		if (!chatId) return;
		const version = sessionVersion.current;
		fetch(`/api/chats/${chatId}`)
			.then((r) => { if (!r.ok) throw new Error(`session read failed: ${r.status}`); return r.json() as Promise<ChatRecord>; })
			.then((body) => {
				if (!savingSessionRef.current && version === sessionVersion.current) {
					setSession({ settings: body.settings, kind: body.kind });
				}
			})
			.catch(() => {});
	}, [chatId]);
	useEffect(() => { readRecord(); }, [readRecord]);

	const matrix = catalog?.studyModels;
	const studyMode = chatId ? resolveStudyMode(session?.settings) : mode ?? catalog?.defaultStudyMode ?? "balanced";
	const sessionRole = role ?? (session?.kind === "practice" ? "practice" : "probing");
	const slot = matrix?.[studyMode]?.[sessionRole];
	const route = (!chatId || session) ? resolveAgentRoute({
		role: sessionRole, studyMode, settings: { studyModels: matrix },
		sessionModelOverride: session?.settings?.model, sessionReasoningOverride: session?.settings?.thinkingLevel,
	}) : undefined;
	const override = { model: route?.model, thinkingLevel: session?.settings?.thinkingLevel };
	const effectiveId = override?.model?.id;
	const effectiveProvider = override?.model?.provider;
	useEffect(() => {
		onModelChange?.(effectiveProvider && effectiveId ? `${effectiveProvider}:${effectiveId}` : undefined);
	}, [effectiveProvider, effectiveId, onModelChange]);
	const storedLevel = override?.thinkingLevel;
	const entry = catalog?.models.find(
		(m) => m.id === effectiveId && m.provider === effectiveProvider,
	);
	const levels = entry?.supportedLevels ?? [];
	const preference = storedLevel ?? slot?.reasoningEffort;
	const effectiveLevel = route?.thinkingLevel;

	// The intuitive dropdown contract (owner, stats-control round 1): any
	// click outside the open menu — or an Esc keypress — closes it. The
	// menu's own surface keeps it open: the toggle buttons live inside the
	// container, and the menu BODY lives in a portal on document.body
	// (MenuShell) — never a container descendant, so its rows are carved
	// out via [data-lh-menu] (the settings sections' discipline; without
	// it a row's pointerdown counts as outside and eats the pick —
	// live-caught in the fix wave, broken since the MenuShell migration).
	useEffect(() => {
		if (open === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || !containerRef.current?.contains(popup.anchorRef?.current ?? null) || !interactions.isElementEligible(popup.rootRef.current)) return;
			const t = e.target as Element;
			if (t instanceof Element && t.closest("[data-lh-menu]")) return;
			if (containerRef.current && !containerRef.current.contains(t)) {
				setOpen(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
		};
	}, [open, interactions]);

	// The session settings response carries the server-clamped effort.
	const saveChat = useCallback(
		async (next: ChatSettings, payload: ChatSettings = next) => {
			if (savingSessionRef.current) return;
			savingSessionRef.current = true;
			sessionVersion.current++;
			setSavingSession(true);
			setError(null);
			try {
				const res = await fetch(`/api/chats/${chatId}/settings`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as { error?: string };
					setError(body.error ?? `settings rejected (${res.status})`);
					return;
				}
				const stored = (await res.json().catch(() => null)) as { settings?: ChatSettings } | null;
				setSession((current) => ({ ...current, settings: stored?.settings ?? next }));
				setOpen(null);
			} catch {
				setError("Could not reach the server — try again.");
			} finally {
				savingSessionRef.current = false;
				sessionVersion.current++;
				setSavingSession(false);
			}
		},
		[chatId],
	);

	const saveDraft = useCallback(async (next: StudyModelSlot) => {
		setError(null);
		try {
			const response = await fetch("/api/settings/studyModels", {
				method: "PUT", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...matrix, [studyMode]: { ...matrix?.[studyMode], [sessionRole]: next } }),
			});
			if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "Không lưu được cấu hình mô hình.");
			notifySettingsSaved("studyModels");
			setOpen(null);
		} catch (error) {
			setError(error instanceof Error ? error.message : "Không lưu được cấu hình mô hình.");
		}
	}, [matrix, studyMode, sessionRole]);

	const defaultEffort = STUDY_ROLE_EFFORTS[studyMode][sessionRole];
	const apply = useCallback((provider: string, id: string) => {
		if (chatId) {
			if (session) void saveChat({ ...session.settings, model: { provider, id } });
		} else {
			void saveDraft({ provider, model: id, reasoningEffort: slot?.reasoningEffort ?? defaultEffort });
		}
	}, [chatId, saveChat, saveDraft, session, slot?.reasoningEffort, defaultEffort]);

	const applyThinking = useCallback((level: RoutingReasoningEffort | undefined) => {
		if (chatId && session) void saveChat({ ...session.settings, thinkingLevel: level });
		else if (!chatId && slot) void saveDraft({ ...slot, reasoningEffort: !level || level === "auto" ? defaultEffort : level });
	}, [chatId, saveChat, saveDraft, session, slot, defaultEffort]);

	// Shortcut seams (keyboard wave A): ⌘K opens the model menu (the
	// universal command convention); Shift+Tab cycles the thinking level
	// up the ladder (wrapping) — the owner's replacement for browser
	// tab-focus. Both work from any focus, including mid-typing.
	useEffect(() => {
		const onOpenPicker = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			setOpen("model");
			setError(null);
			refresh(); // mid-session key changes widen the menu (cache fix)
		};
		window.addEventListener("lh:kbd-open-model-picker", onOpenPicker);
		return () => window.removeEventListener("lh:kbd-open-model-picker", onOpenPicker);
	}, [refresh, interactions]);

	useEffect(() => {
		const onCycleThinking = () => {
			if (!isInputShortcutScopeEligible(containerRef.current, interactions)) return;
			if (levels.length === 0) return;
			const idx = effectiveLevel === undefined ? -1 : levels.indexOf(effectiveLevel);
			const next = levels[(idx + 1) % levels.length];
			if (next === undefined) return;
			applyThinking(next);
		};
		window.addEventListener("lh:kbd-cycle-thinking", onCycleThinking);
		return () => window.removeEventListener("lh:kbd-cycle-thinking", onCycleThinking);
	}, [levels, effectiveLevel, applyThinking, interactions]);

	const pickModel = (m: ModelCatalogEntry) => apply(m.provider, m.id);

	// Stale-while-revalidate on manual open too (⌘K covers the keyboard
	// path above): the cached list shows instantly, the fresh federation
	// swaps in when it lands.
	const openMenu = (kind: "model" | "thinking") => {
		setOpen((o) => (o === kind ? null : kind));
		setError(null);
		if (kind === "model") refresh();
	};

	return (
		<div ref={containerRef} className="relative flex items-center gap-1.5" data-testid="model-control">
			{chatId && session && (
				<StudyModeSelect
					value={studyMode}
					disabled={savingSession}
					onChange={(studyMode) => void saveChat({ ...session.settings, studyMode })}
				/>
			)}
			{chatId && session?.kind === "practice" && (
				<label className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
					title="Tự bỏ xen kẽ khi luyện riêng một dạng hoặc một lỗi">
					<input type="checkbox" className="size-3.5 accent-primary" checked={session.settings?.interleave !== false}
						disabled={savingSession} onChange={(event) => {
							const interleave = event.currentTarget.checked;
							void saveChat({ ...session.settings, interleave }, { interleave });
						}} />
					Xen kẽ dạng bài
				</label>
			)}
			{error && open === null && <span role="alert" className="text-xs text-error">{error}</span>}
			<Hint
				label={effectiveId ? `${effectiveProvider ? `${effectiveProvider}:` : ""}${effectiveId}` : "Model selector"}
				action="open-model-picker"
				side="bottom"
			>
				<ModelPickerPill
					data-testid="stats-model"
					onClick={() => openMenu("model")}
					aria-expanded={open === "model"}
				>{effectiveId ? prettyModel(effectiveId) : "—"}</ModelPickerPill>
			</Hint>
			<Hint
				// "Thinking" + its real shortcut via the registry (owner interlude
				// 2026-09-25): ⇧⇥ cycles the level, so "Thinking (⇧⇥)" —
				// rebind-live like every Hint suffix.
				label="Thinking"
				action="cycle-thinking"
				side="bottom"
			>
				<ModelPickerPill
					data-testid="stats-thinking"
					onClick={() => {
						if (entry === undefined) return;
						openMenu("thinking");
					}}
					aria-expanded={open === "thinking"}
				>{!effectiveId ? "—" : preference === "auto" ? "Tự động" : effectiveLevel === undefined ? "—" : (THINKING_LABEL[effectiveLevel] ?? effectiveLevel)}</ModelPickerPill>
			</Hint>

			{/* The shared dropdown body (extracted 2026-09-20): the agent
			    settings' slot selects and the setup dialog use the exact same
			    one. */}
			{open === "model" && (
				<MenuShell
					anchorRef={containerRef}
					testid="model-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-[22rem] flex-col rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					{error && <div className="mb-1.5 text-destructive">{error}</div>}
					{chatId && session?.settings?.model && (
						<button type="button" className="rounded-md px-2 py-1.5 text-left hover:bg-accent"
							onClick={() => void saveChat({ ...session.settings, model: undefined })}>Dùng mô hình theo vai trò</button>
					)}
					<ModelMenuList
						models={catalog?.models}
						effectiveId={effectiveId}
						effectiveProvider={effectiveProvider}
						onPick={pickModel}
						footer={
							catalog && catalog.models.length === 0
								? "No models — add a provider key in Providers"
								: chatId
									? "This session's model"
									: "Mô hình mặc định cho vai trò trong chế độ học đang chọn"
						}
					/>
				</MenuShell>
			)}

			{open === "thinking" && (
				<MenuShell
					anchorRef={containerRef}
					testid="thinking-menu" onClose={() => { setOpen(null); return "closed"; }}
					preferredSide="up"
					menuClass="flex w-44 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<button type="button" aria-pressed={preference === "auto"} className="rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => applyThinking("auto")}>
						Tự động theo chế độ học
					</button>
					{chatId && storedLevel !== undefined && (
						<button type="button" className="rounded-md px-2 py-1.5 text-left hover:bg-accent" onClick={() => applyThinking(undefined)}>
							Theo cấu hình vai trò
						</button>
					)}
					<ThinkingMenuList
						levels={catalog ? levels : []}
						effectiveLevel={effectiveLevel}
						onPick={(level) => applyThinking(level as ThinkingLevel)}
						empty={catalog ? (effectiveId ? `${prettyModel(effectiveId)} has no thinking levels.` : "Pick a model first.") : "Loading…"}
						footer="Levels this model actually supports"
					/>
					{error && <div className="mt-1 text-destructive">{error}</div>}
				</MenuShell>
			)}
		</div>
	);
}
