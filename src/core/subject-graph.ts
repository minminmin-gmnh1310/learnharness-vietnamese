import { createHash, randomBytes } from "node:crypto";
import type { GraphChain, GraphNode, ProvenancePoint } from "./contracts/graph.ts";
import type { GraphStore } from "./ports.ts";
import type { DerivedGraph } from "./graph.ts";

export interface SubjectReconciliation {
	duplicates: Array<{ duplicateId: string; canonicalId: string }>;
	chains: Array<{ premises: string[]; conclusion: string }>;
}

export function scopeSubjectGraph(graph: DerivedGraph, sources: ReadonlySet<string>): DerivedGraph {
	const belongs = ({ provenance }: { provenance: ProvenancePoint[] }) => provenance.some(({ chatId }) => sources.has(chatId));
	const ids = new Set(graph.nodes.map(({ id }) => id));
	const chains = graph.chains.filter((chain) => belongs(chain) && ids.has(chain.conclusion) && chain.premises.every((id) => ids.has(id)));
	const endpoints = new Set(chains.flatMap(({ premises, conclusion }) => [...premises, conclusion]));
	const nodes = graph.nodes.filter((node) => belongs(node) || endpoints.has(node.id));
	return { nodes, chains };
}

export function subjectGraphFingerprint(graph: DerivedGraph, sources: ReadonlySet<string>, language: string): string {
	return createHash("sha256").update(JSON.stringify([language, [...sources].sort(), graph])).digest("hex");
}

function mergeProvenance(nodes: readonly { provenance: ProvenancePoint[] }[]): ProvenancePoint[] {
	const points = new Map<string, ProvenancePoint>();
	for (const { provenance } of nodes) for (const point of provenance) {
		points.set(JSON.stringify([point.chatId, point.messageId]), point);
	}
	return [...points.values()];
}

const chainKey = ({ premises, conclusion }: { premises: readonly string[]; conclusion: string }) =>
	JSON.stringify([[...premises].sort(), conclusion]);

/** The caller holds the graph merge gate. Keep the earliest ID and all
 * evidence, updating arguments in every subject that used a merged node. */
export function applySubjectReconciliation(store: GraphStore, scope: DerivedGraph, sourceIds: ReadonlySet<string>, plan: SubjectReconciliation) {
	const nodesById = new Map(scope.nodes.map((node) => [node.id, node]));
	const order = new Map(scope.nodes.map(({ id }, index) => [id, index]));
	const parents = new Map<string, string>();
	const preferred = new Set<string>();
	const resolve = (id: string): string => {
		while (parents.has(id)) id = parents.get(id)!;
		return id;
	};
	for (const { duplicateId, canonicalId } of plan.duplicates) {
		if (!nodesById.has(duplicateId) || !nodesById.has(canonicalId) || duplicateId === canonicalId) continue;
		const a = resolve(duplicateId), b = resolve(canonicalId);
		if (a === b) continue;
		if (order.get(a)! < order.get(b)!) parents.set(b, a);
		else parents.set(a, b);
		preferred.add(canonicalId);
	}

	const groups = new Map<string, GraphNode[]>();
	for (const node of scope.nodes) {
		const id = resolve(node.id);
		const group = groups.get(id) ?? [];
		group.push(node);
		groups.set(id, group);
	}
	const preferredByRoot = new Map<string, string>();
	for (const [id, group] of groups) {
		if (group.length < 2) continue;
		preferredByRoot.set(id, group.find((node) => preferred.has(node.id))?.id ?? id);
	}

	const existing = store.readChains();
	const chains = parents.size ? existing.flatMap((chain): GraphChain[] => {
		if (!parents.has(chain.conclusion) && !chain.premises.some((id) => parents.has(id))) return [chain];
		const conclusion = resolve(chain.conclusion);
		const premises = [...new Set(chain.premises.map(resolve))];
		// The remapped premises already assert their own conclusion.
		if (premises.includes(conclusion)) return [];
		return [{ ...chain, premises, conclusion }];
	}) : existing;
	const seen = new Set(chains.map(chainKey));
	const added: GraphChain[] = [];
	for (const chain of plan.chains) {
		const ids = [...chain.premises, chain.conclusion];
		if (!ids.every((id) => nodesById.has(id))) continue;
		const conclusion = resolve(chain.conclusion);
		const premises = [...new Set(chain.premises.map(resolve))];
		if (!premises.length || premises.includes(conclusion)) continue;
		const key = chainKey({ premises, conclusion });
		if (seen.has(key)) continue;
		const provenance = mergeProvenance([...premises, conclusion].flatMap((id) => groups.get(id) ?? []))
			.filter(({ chatId }) => sourceIds.has(chatId));
		if (new Set(provenance.map(({ chatId }) => chatId)).size < 2) continue;
		seen.add(key);
		added.push({ id: `arg_${randomBytes(6).toString("hex")}`, premises, conclusion, createdAt: new Date().toISOString(), provenance });
	}

	if (parents.size) {
		const rawNodes = store.readNodes();
		const firstLine = new Map<string, GraphNode>();
		for (const node of rawNodes) if (!firstLine.has(node.id)) firstLine.set(node.id, node);
		const emitted = new Set<string>();
		const nodes = rawNodes.flatMap((node): GraphNode[] => {
			const id = resolve(node.id);
			const preferredId = preferredByRoot.get(id);
			if (!preferredId) return [node];
			const canonical = firstLine.get(preferredId)!;
			const lines: GraphNode[] = [];
			if (!emitted.has(id)) {
				lines.push({ ...canonical, id, createdAt: firstLine.get(id)!.createdAt });
				emitted.add(id);
			}
			// Keep separate source rows so removing a source later still strips
			// its wording as well as its provenance.
			if (node !== canonical) {
				const aliases = node.name === canonical.name ? node.aliases : [...new Set([...node.aliases, node.name])];
				lines.push({ ...node, id, aliases });
			}
			return lines;
		});
		// Retarget arguments first: both old and new IDs are live if interrupted.
		store.rewriteLedgers({ chains: [...chains, ...added] });
		store.rewriteLedgers({ nodes });
	} else {
		for (const chain of added) store.appendChain(chain);
	}
	return { mergedDuplicates: parents.size, addedChains: added.length };
}
