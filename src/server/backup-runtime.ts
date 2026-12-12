import path from "node:path";
import { AUTH_FILE, PATHS } from "../../config.ts";
import { hasRunningJobs } from "../agent/subagents/aborts.ts";
import { hasRunningExtraction } from "../agent/subagents/extraction.ts";
import { emit } from "../core/events.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import { hasRunningAutoTitle } from "./auto-title.ts";
import { createBackupService } from "./backup.ts";
import { hasRunningCompaction } from "./compaction.ts";
import { hasRunningMistakeScan } from "./mistakes.ts";
import { hasRunningMistakeReview, invalidateMistakeReview } from "./mistake-review.ts";
import { sideChats } from "./side-chat.ts";
import { hasRunningSubjectSync } from "./subject-graph-sync.ts";
import { hasRunningSubjectNotebookCompile } from "./subject-notebook.ts";
import { hasRunningTurns } from "./turn-liveness.ts";

const globals = globalThis as typeof globalThis & {
	__elnopeBackup?: ReturnType<typeof createBackupService>;
	__elnopeBackupTimer?: NodeJS.Timeout;
};

export function backupBusy(): boolean {
	return hasRunningTurns() || hasRunningJobs() || hasRunningExtraction() || hasRunningCompaction() ||
		hasRunningMistakeScan() || hasRunningMistakeReview() || hasRunningSubjectSync() || hasRunningSubjectNotebookCompile() ||
		hasRunningAutoTitle() || sideChats.hasRunningWork();
}

export const backups = globals.__elnopeBackup ??= createBackupService({
	dataDir: PATHS.data,
	protectedPaths: [process.env.LH_AUTH_FILE ? path.dirname(AUTH_FILE) : AUTH_FILE],
	readSettings,
	writeSettings,
	busy: backupBusy,
	onRestore: () => {
		invalidateMistakeReview();
		emit("chats-changed", {});
		emit("sources-changed", {});
		emit("mistakes-changed", {});
	},
});

export function startBackupSchedule() {
	if (globals.__elnopeBackupTimer || process.env.NODE_ENV === "test" ||
		process.env.NEXT_PHASE === "phase-production-build" || process.env.LH_DISABLE_SCHEDULED_BACKUP === "1") return;
	const check = () => { void backups.checkSchedule().catch(() => console.error("[backup] scheduled check failed")); };
	globals.__elnopeBackupTimer = setInterval(check, 3_600_000).unref();
	setImmediate(check).unref();
}
