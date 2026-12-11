import type { CatalogProvider, ModelCatalogEntry, ModelCatalogRefreshResponse, ModelCatalogResponse } from "./models.ts";
import type { StudyMode, StudyModelsSettings } from "../settings.ts";

/** App HTTP picker response; discovery errors are UI-only, not plugin inference metadata. */
export interface ModelCatalogHttpResponse extends ModelCatalogResponse {
	studyModels?: StudyModelsSettings;
	defaultStudyMode?: StudyMode;
	/** Configured choices the Agent tab can save while a connection is offline. */
	routingModels?: ModelCatalogEntry[];
	providers: (CatalogProvider & { catalogError?: string })[];
}

export interface ModelCatalogHttpRefreshResponse extends ModelCatalogRefreshResponse {
	catalog: ModelCatalogHttpResponse;
}
