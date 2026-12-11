"use client";

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { bindingForAction, formatBinding, kbdEventForAction } from "@/src/core";
import { finishDictation, isDictationActive } from "./dictation";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "./plugin-question-keys";
import { useKeymapRevision } from "./plugin-shortcuts";

const action = "toggle-response-dock";
const editor = "[data-response-dock-focus]";

export function ResponseDockKeyHint() {
	useKeymapRevision();
	const binding = formatBinding(bindingForAction(action));
	return binding ? <kbd className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{binding}</kbd> : null;
}

export function responseDockGeometry(available: number, base: number) {
	const margin = Math.max((available - base) / 2, 0);
	return { width: base + margin / 2, margin };
}

export function useResponseDockShortcut({
	questionKey, expanded, dockRef, scrollRef, open, close,
}: {
	questionKey: string | null;
	expanded: boolean;
	dockRef: RefObject<HTMLElement | null>;
	scrollRef: RefObject<HTMLElement | null>;
	open: () => void;
	close: () => void;
}) {
	const controller = useOptionalInteractionLayers();
	const focus = useRef<{ questionKey: string; expanded: boolean } | null>(null);
	const manuallyClosed = useRef<string | null>(null);
	// A dictation flush may outlive the question or its surface.
	const current = useRef({ questionKey, open, close });
	current.current = { questionKey, open, close };
	const eligible = () => isInteractionScopeEligible(dockRef.current, controller);
	useLayoutEffect(() => {
		if (focus.current?.questionKey !== questionKey) focus.current = null;
		if (focus.current && focus.current.expanded === expanded) {
			focus.current = null;
			if (expanded) dockRef.current?.querySelector<HTMLElement>(editor)?.focus({ preventScroll: true });
			else if (scrollRef.current) {
				scrollRef.current.tabIndex = -1;
				scrollRef.current.focus({ preventScroll: true });
			}
		}
	}, [questionKey, expanded, dockRef, scrollRef]);

	useEffect(() => {
		if (!questionKey) return;
		let awaitingDictation = false;
		let disposed = false;
		const toggle = (event: Event) => {
			if (event.defaultPrevented || !isInteractionScopeEligible(dockRef.current, controller)) return;
			event.preventDefault();
			if (expanded) {
				manuallyClosed.current = questionKey;
				focus.current = { questionKey, expanded: false };
				current.current.close();
				return;
			}
			if (awaitingDictation) return;
			const show = () => {
				if (disposed || current.current.questionKey !== questionKey || !isInteractionScopeEligible(dockRef.current, controller)) return;
				manuallyClosed.current = null;
				focus.current = { questionKey, expanded: true };
				current.current.open();
			};
			if (isDictationActive()) {
				awaitingDictation = true;
				void finishDictation().then(show, () => {}).finally(() => { awaitingDictation = false; });
			} else show();
		};
		window.addEventListener(kbdEventForAction(action), toggle);
		return () => {
			disposed = true;
			window.removeEventListener(kbdEventForAction(action), toggle);
		};
	}, [questionKey, expanded, controller, dockRef]);

	function onKeyDownCapture(event: KeyboardEvent<HTMLElement>) {
		if (!expanded || !questionKey || event.key !== "Escape" || event.defaultPrevented
			|| composingQuestionKey(event.nativeEvent) || pluginQuestionKeySuppressed(event.nativeEvent)
			|| !eligible() || controller?.isEscapeOwned(event.nativeEvent)
			|| !(event.target as HTMLElement).closest(editor)) return;
		// The focused field already owns Escape while dictation is active.
		if (isDictationActive()) return;
		event.preventDefault();
		event.stopPropagation();
		controller?.claimEscape(event);
		manuallyClosed.current = questionKey;
		focus.current = { questionKey, expanded: false };
		close();
	}

	return { onKeyDownCapture, manuallyClosed };
}
