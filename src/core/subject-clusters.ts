import type { GraphChain, GraphNode, GraphPositionLedger, Position, ProvenancePoint } from "./contracts.ts";
import { LINK_DISTANCE } from "./layout.ts";
import { seededRandom } from "./question-core.ts";
import { attachImpToCommunities, birthSessionOf, birthSessionPartition } from "./session-clusters.ts";

export interface GraphSubjectResolver {
	names: ReadonlyMap<string, string>;
	subjectsForSource(sourceId: string): Iterable<string>;
}

export function graphCommunities(nodes: readonly GraphNode[], chains: readonly GraphChain[], resolver?: GraphSubjectResolver) {
	const subjectsById = new Map<string, string[]>();
	const primary = new Map<string, string>();
	const labels = new Map<string, string>();
	if (resolver) {
		const direct = (points: readonly ProvenancePoint[]) => new Set(points.flatMap(({ chatId }) =>
			[...resolver.subjectsForSource(chatId)].filter((id) => resolver.names.has(id)).sort()));
		const record = (id: string, ids: Set<string>) => {
			const first = ids.values().next().value;
			if (first === undefined) return;
			const clusterId = `subject:${first}`;
			primary.set(id, clusterId);
			labels.set(clusterId, resolver.names.get(first)!);
			subjectsById.set(id, [...ids].sort());
		};
		const byEndpoint = new Map<string, Set<string>>();
		for (const chain of chains) {
			const ids = direct(chain.provenance);
			if (!ids.size) continue;
			record(chain.id, ids);
			for (const id of [...chain.premises, chain.conclusion]) {
				const inherited = byEndpoint.get(id) ?? new Set<string>();
				for (const subjectId of ids) inherited.add(subjectId);
				byEndpoint.set(id, inherited);
			}
		}
		for (const node of nodes) {
			const ids = direct(node.provenance);
			for (const id of byEndpoint.get(node.id) ?? []) ids.add(id);
			record(node.id, ids);
		}
	}
	const communities = birthSessionPartition(nodes, (node) => primary.get(node.id) ?? birthSessionOf(node));
	const propositionCounts = new Map(communities.map(({ id, members }) => [id, members.length]));
	attachImpToCommunities(communities, nodes, chains, (id) => primary.get(id));
	const subjectClusters = Object.fromEntries(communities.flatMap(({ id, members }) =>
		labels.has(id) ? members.map((nodeId) => [nodeId, id]) : []));
	return { communities, labels, propositionCounts, subjectsById, subjectClusters };
}

type Communities = ReturnType<typeof graphCommunities>;

/** Move nodes with legacy or reassigned coordinates into their current Subject.
 * Stable members anchor new nodes, so ordinary merges keep the existing map. */
export function seedSubjectPositions(layout: GraphPositionLedger, grouping: Communities) {
	const previous = new Map(Object.entries(layout.positions));
	let changed = false;
	for (const { id, members } of grouping.communities) {
		if (!grouping.labels.has(id)) continue;
		const stable = members.filter((nodeId) => layout.subjectClusters?.[nodeId] === id && previous.has(nodeId));
		if (stable.length === members.length) continue;
		const center = subjectCenter(previous, stable.length ? stable : members, id, grouping.communities.length);
		const stableIds = new Set(stable);
		for (const nodeId of members) {
			if (stableIds.has(nodeId)) continue;
			const random = seededRandom(nodeId);
			const angle = random() * Math.PI * 2;
			const radius = 0.4 * LINK_DISTANCE * Math.sqrt(random() * members.length);
			previous.set(nodeId, { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
		}
		changed = true;
	}
	return { previous, changed };
}

function subjectCenter(positions: ReadonlyMap<string, Position>, members: readonly string[], id: string, groupCount: number): Position {
	let x = 0, y = 0, count = 0;
	for (const nodeId of members) {
		const position = positions.get(nodeId);
		if (!position) continue;
		x += position.x;
		y += position.y;
		count++;
	}
	if (count) return { x: x / count, y: y / count };
	const angle = seededRandom(id)() * Math.PI * 2;
	const radius = LINK_DISTANCE * Math.sqrt(groupCount);
	return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}
