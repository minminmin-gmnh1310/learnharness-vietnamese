"use client";

import { memo, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDownIcon, DumbbellIcon, ExternalLinkIcon, Trash2Icon } from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sessionMessageHref, type MistakeListItem } from "@/src/core";

export const MISTAKE_ERROR_LABELS: Record<MistakeListItem["errorType"], string> = {
	incomplete_reasoning: "Thiếu bước suy luận",
	confusable_pair: "Nhầm khái niệm",
	formula_error: "Sai công thức",
	concept_gap: "Hổng kiến thức nền",
	careless: "Bất cẩn",
	unanswered: "Chưa trả lời",
};

function Pill({ children, className }: { children: ReactNode; className?: string }) {
	return <span className={cn("max-w-full truncate rounded-full bg-muted/55 px-2 py-0.5 text-xs text-muted-foreground", className)}>{children}</span>;
}

function Detail({ title, text }: { title: string; text: string }) {
	return (
		<div className="min-w-0 break-words">
			<h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
			<HostMarkdown text={text} />
		</div>
	);
}

export const MistakeCard = memo(function MistakeCard({ item, subject, busy, drilling, onDrill, onToggle, onDelete }: {
	item: MistakeListItem;
	subject: string;
	busy: boolean;
	drilling: boolean;
	onDrill: (item: MistakeListItem) => void;
	onToggle: (item: MistakeListItem) => void;
	onDelete: (item: MistakeListItem) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const detailsId = useId();
	return (
		<article data-testid="mistake-card" className="rounded-xl border border-border/80 bg-card [content-visibility:auto] [contain-intrinsic-size:auto_120px]">
			<header className="flex items-start gap-3 px-4 py-3">
				<div className="min-w-0 flex-1">
					<div className={cn("break-words text-sm font-medium", !expanded && "max-h-20 overflow-hidden")}>
						<HostMarkdown text={item.question} />
					</div>
					<div className="mt-2 flex flex-wrap items-center gap-1.5">
						<Pill className={item.verdict === "missed" ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary"}>
							{item.verdict === "missed" ? "Sai" : "Đúng một phần"}
						</Pill>
						<Pill>{MISTAKE_ERROR_LABELS[item.errorType]}</Pill>
						<Pill>{subject}</Pill>
						{item.topic && <span className="truncate text-xs text-muted-foreground">{item.topic}</span>}
					</div>
				</div>
				<Button type="button" variant="ghost" size="icon-sm" aria-label={expanded ? "Thu gọn lỗi" : "Xem chi tiết lỗi"}
					aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined} onClick={() => setExpanded(!expanded)}>
					<ChevronDownIcon className={cn("size-4 transition-transform", expanded && "rotate-180")} aria-hidden="true" />
				</Button>
			</header>
			{expanded && (
				<div id={detailsId} className="border-t border-border/70">
					<div className="grid gap-4 px-4 py-4 text-sm">
						<section data-testid="mistake-detail-block" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
							<div className="rounded-lg bg-muted/40 p-3"><Detail title="Bạn trả lời" text={item.userAnswer} /></div>
							<div className="rounded-lg bg-muted/40 p-3"><Detail title="Đáp án chuẩn" text={item.correctAnswer} /></div>
						</section>
						<section data-testid="mistake-detail-block"><Detail title="Điểm hổng cốt lõi" text={item.coreGap} /></section>
						<section data-testid="mistake-detail-block" className="rounded-lg border border-primary/20 bg-primary/5 p-3">
							<Detail title="Quy tắc nhớ nhanh" text={item.rule} />
						</section>
					</div>
					<footer className="flex flex-wrap items-center gap-2 border-t border-border/70 px-4 py-2.5">
						<Button type="button" size="sm" variant="secondary" disabled={drilling || busy} onClick={() => onDrill(item)}>
							<DumbbellIcon aria-hidden="true" />Luyện lại lỗi này
						</Button>
						<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onToggle(item)}>
							{item.status === "open" ? "Đánh dấu đã nắm" : "Mở lại"}
						</Button>
						<div className="ml-auto flex min-w-0 items-center gap-1.5">
							{item.sessionTitle && (
								<Link href={sessionMessageHref(item.sessionId, item.messageId)} scroll={false}
									className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
									title={item.sessionTitle} aria-label={`Mở phiên gốc: ${item.sessionTitle}`}>
									<ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
									<span className="max-w-44 truncate">{item.sessionTitle}</span>
								</Link>
							)}
							<Button type="button" size="icon-sm" variant="ghost" disabled={busy} title="Xóa lỗi" aria-label="Xóa lỗi"
								className="text-muted-foreground hover:text-destructive" onClick={() => onDelete(item)}>
								<Trash2Icon aria-hidden="true" />
							</Button>
						</div>
					</footer>
				</div>
			)}
		</article>
	);
});
