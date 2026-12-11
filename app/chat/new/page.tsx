import { NewSession } from "@/components/new-session";
import { readSettingsRecord, stores } from "@/src/server";
import { studyModelsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * The draft view behind "+ New session" (owner, 2026-09-13): NO session is
 * created until the first message is sent — the view is a sessionless empty
 * chat; on send it creates the chat (title = that message) and redirects to
 * the real page, whose initialPrompt path delivers the message as turn 1.
 * Static segment beats the dynamic [id] route — "new" is never a chat id.
 */
export default async function NewSessionPage({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string; subjectId?: string }>;
}) {
	const { mode, subjectId } = await searchParams;
	const subject = typeof subjectId === "string" ? stores.subjectStore.get(subjectId) : undefined;
	return (
		<NewSession
			key={subject?.id}
			initialConfigured={studyModelsConfigured(readSettingsRecord()?.studyModels)}
			mode={mode === "practice" ? "practice" : "teach"}
			subjectId={subject?.id}
			subjectName={subject?.name}
			studyMode={subject?.defaultStudyMode}
		/>
	);
}
