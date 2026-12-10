import { refreshOpenRouterCatalog } from "@/src/server";

export async function POST(): Promise<Response> {
	const catalog = await refreshOpenRouterCatalog();
	return Response.json(catalog, { status: catalog.refreshFailed && catalog.fetchedAt === null ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
