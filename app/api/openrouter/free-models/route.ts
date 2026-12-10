import { currentOpenRouterCatalog, initializeOpenRouterCatalog, restoreOpenRouterCatalog } from "@/src/server";

export async function GET(): Promise<Response> {
	initializeOpenRouterCatalog();
	await restoreOpenRouterCatalog();
	return Response.json(currentOpenRouterCatalog(), { headers: { "Cache-Control": "no-store" } });
}
