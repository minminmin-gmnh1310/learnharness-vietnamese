"use client";

import { isStudyMode, STUDY_MODES, type StudyMode } from "@/src/core";

export const STUDY_MODE_LABELS: Record<StudyMode, string> = {
	fast: "Học nhanh",
	balanced: "Học cân bằng",
	deep: "Học sâu",
};

interface StudyModeControlProps {
	value: StudyMode;
	onChange: (mode: StudyMode) => void;
	disabled?: boolean;
}

export function StudyModeSelect({ value, onChange, disabled, label = "Chế độ học" }: StudyModeControlProps & { label?: string }) {
	return (
		<select
			aria-label={label}
			value={value}
			disabled={disabled}
			onChange={(event) => {
				const mode = event.currentTarget.value;
				if (isStudyMode(mode)) onChange(mode);
			}}
			className="rounded-md border border-border/60 bg-background px-2 py-0.5 text-xs text-foreground disabled:opacity-50"
		>
			{STUDY_MODES.map((mode) => <option key={mode} value={mode}>{STUDY_MODE_LABELS[mode]}</option>)}
		</select>
	);
}

export function StudyModeSegments({ value, onChange, disabled }: StudyModeControlProps) {
	return (
		<div role="group" aria-label="Chế độ học" className="flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5">
			{STUDY_MODES.map((mode) => (
				<button
					key={mode}
					type="button"
					aria-pressed={value === mode}
					disabled={disabled}
					onClick={() => onChange(mode)}
					className={`whitespace-nowrap rounded-sm px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50 ${value === mode ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`}
				>
					{STUDY_MODE_LABELS[mode]}
				</button>
			))}
		</div>
	);
}
