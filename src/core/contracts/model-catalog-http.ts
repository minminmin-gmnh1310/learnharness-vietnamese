import type { CatalogProvider, ModelCatalogEntry, ModelCatalogRefreshResponse, ModelCatalogResponse } from "./models.ts";
import type { AgentRoutingSettings } from "../settings.ts";

/** App HTTP picker response; discovery errors are UI-only, not plugin inference metadata. */
export interface ModelCatalogHttpResponse extends ModelCatalogResponse {
	agentRouting?: AgentRoutingSettings;
	/** Configured choices the routing editor can save while a connection is offline. */
	routingModels?: ModelCatalogEntry[];
	providers: (CatalogProvider & { catalogError?: string })[];
}

export interface ModelCatalogHttpRefreshResponse extends ModelCatalogRefreshResponse {
	catalog: ModelCatalogHttpResponse;
}
