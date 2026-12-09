"use client";

import type { ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, FolderIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { buildSessionTree, type ChatListItem, type SessionTreeNode, type SourceOrganization, type Subject } from "@/src/core";
import { UNASSIGNED_SUBJECT } from "@/components/subject-controls";

export function buildSubjectSessionGroups(chats: readonly ChatListItem[], subjects: readonly Subject[],
	organization: SourceOrganization | undefined, options: Parameters<typeof buildSessionTree<ChatListItem>>[2],
	assignments: ReadonlyMap<string, { subjectId: string | null }>) {
	const grouped = new Map(subjects.map((subject) => [subject.id, { subject, chats: [] as ChatListItem[] }]));
	const unassigned: ChatListItem[] = [];
	for (const chat of chats) {
		const assignment = assignments.get(chat.id);
		const subjectId = assignment ? assignment.subjectId : chat.subjectId;
		const group = subjectId ? grouped.get(subjectId) : undefined;
		(group?.chats ?? unassigned).push(chat);
	}
	return {
		groups: Array.from(grouped.values(), ({ subject, chats }) => ({
			subject, count: chats.length, tree: buildSessionTree(chats, undefined, options),
		})),
		unassigned: buildSessionTree(unassigned, organization, options),
	};
}

export function SubjectSidebarSection({ groups, open, onToggle, isGroupOpen, onToggleGroup, onCreate, onStart, onManage, renderSessions, children }: {
	groups: ReturnType<typeof buildSubjectSessionGroups>["groups"];
	open: boolean;
	onToggle: () => void;
	isGroupOpen: (id: string) => boolean;
	onToggleGroup: (id: string) => void;
	onCreate: () => void;
	onStart: (id: string) => void;
	onManage: (id: string) => void;
	renderSessions: (tree: SessionTreeNode<ChatListItem>[]) => ReactNode;
	children: ReactNode;
}) {
	const HeaderChevron = open ? ChevronDownIcon : ChevronRightIcon;
	return (
		<>
			<section aria-label="Môn học">
				<div className="flex items-center justify-between gap-1 px-3 py-1 text-xs text-muted-foreground">
					<button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 items-center gap-1 rounded px-1 py-1 hover:bg-accent hover:text-foreground">
						<HeaderChevron aria-hidden className="size-3.5" />Môn học
					</button>
					<button type="button" aria-label="+ Môn học" onClick={onCreate} className="flex shrink-0 items-center gap-1 rounded px-1 py-1 hover:bg-accent hover:text-foreground">
						<PlusIcon aria-hidden className="size-3.5" />Môn học
					</button>
				</div>
				{open && groups.map(({ subject, count, tree }) => {
					const expanded = isGroupOpen(subject.id);
					const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
					return (
						<div key={subject.id} data-testid="subject-sidebar-group">
							<div className="flex items-center gap-0.5 px-2">
								<button type="button" title={subject.name} aria-expanded={expanded} onClick={() => onToggleGroup(subject.id)}
									className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1.5 text-left text-sm hover:bg-accent">
									<Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
									<FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
									<span className="min-w-0 flex-1 truncate">{subject.name}</span>
									<span aria-label={`${count} phiên`} className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
								</button>
								<button type="button" title="Bắt đầu chat mới" aria-label={`Bắt đầu chat mới trong ${subject.name}`} onClick={() => onStart(subject.id)}
									className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><PlusIcon aria-hidden className="size-3.5" /></button>
								<button type="button" title="Cài đặt môn học" aria-label={`Cài đặt môn học ${subject.name}`} onClick={() => onManage(subject.id)}
									className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><SettingsIcon aria-hidden className="size-3.5" /></button>
							</div>
							{expanded && renderSessions(tree)}
						</div>
					);
				})}
			</section>
			<section aria-label={UNASSIGNED_SUBJECT}>
				<h3 className="px-4 py-1 text-xs text-muted-foreground">{UNASSIGNED_SUBJECT}</h3>
				{children}
			</section>
		</>
	);
}
