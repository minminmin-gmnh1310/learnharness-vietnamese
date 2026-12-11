import { AGENT_ROLE_LABELS, ROUTING_REASONING_LABELS, type AgentRouteMetadata } from "@/src/core";

export function AgentRouteBadge({ route }: { route: AgentRouteMetadata }) {
	return <>
		<span data-testid="agent-route" title={`${route.model.provider}:${route.model.id}`}
			className="inline-block max-w-full truncate rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
			{AGENT_ROLE_LABELS[route.role]} · {route.model.provider} / {route.model.id}
			{route.reasoningEffort && ` · Suy luận ${ROUTING_REASONING_LABELS[route.reasoningEffort]}`}
		</span>
		{route.failover && <p className="text-[11px] text-muted-foreground" data-testid="agent-failover">
			Mô hình chính không khả dụng ({route.failover.status}), đã chuyển sang {route.model.provider} / {route.model.id}.
		</p>}
	</>;
}
