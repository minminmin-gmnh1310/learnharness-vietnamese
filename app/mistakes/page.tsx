import { MistakesScreen } from "@/components/mistakes-screen";
import { studyModelsConfigured } from "@/src/core";
import { readSettingsRecord } from "@/src/server";

export const dynamic = "force-dynamic";

export default function MistakesPage() {
	return <MistakesScreen initialConfigured={studyModelsConfigured(readSettingsRecord()?.studyModels)} />;
}
