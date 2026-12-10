import type { CatalogProvider, ModelCatalogRefreshResponse, ModelCatalogResponse } from "./models.ts";
import type { AgentRoutingSettings } from "../settings.ts";

/** App HTTP picker response; discovery errors are UI-only, not plugin inference metadata. */
export interface ModelCatalogHttpResponse extends ModelCatalogResponse {
	agentRouting?: AgentRoutingSettings;
	providers: (CatalogProvider & { catalogError?: string })[];
}

export interface ModelCatalogHttpRefreshResponse extends ModelCatalogRefreshResponse {
	catalog: ModelCatalogHttpResponse;
}
