import type { StudyMode } from "../settings.ts";

export interface SubjectSource {
	id: string;
	name: string;
	path: string;
	addedAt: string;
}

export interface Subject {
	id: string;
	name: string;
	instructions: string;
	defaultStudyMode: StudyMode;
	sources: SubjectSource[];
	createdAt: string;
	updatedAt: string;
}

export interface SubjectGraphSyncSummary {
	extractedSessions: number;
	skippedSessions: number;
	addedNodes: number;
	addedChains: number;
	mergedDuplicates: number;
	issues: Array<{ sessionId?: string; error: string }>;
}
