// Sidebar list of the tickets `tk ready` would show. Built from Obsidian's own file-list
// classes (tree-item / nav-file), so it looks native without a stylesheet.
import { ItemView, Keymap, TFile, WorkspaceLeaf } from 'obsidian';
import type { TicketInfo } from './format';

export const READY_VIEW = 'tickets-ready';

export interface ReadySource {
	readyList(): Promise<TicketInfo[]>;
}

export class ReadyView extends ItemView {
	constructor(leaf: WorkspaceLeaf, private source: ReadySource) {
		super(leaf);
	}

	getViewType(): string {
		return READY_VIEW;
	}

	getDisplayText(): string {
		return 'Ready tickets';
	}

	getIcon(): string {
		return 'list-checks';
	}

	async onOpen(): Promise<void> {
		await this.refresh();
	}

	async refresh(): Promise<void> {
		const tickets = await this.source.readyList();
		const el = this.contentEl;
		el.empty();
		el.createDiv({
			cls: 'pane-empty',
			text: tickets.length ? `${tickets.length} ready, by priority` : 'Nothing is ready.',
		});
		for (const t of tickets) {
			const item = el.createDiv({ cls: 'tree-item nav-file' });
			const self = item.createDiv({ cls: 'tree-item-self is-clickable nav-file-title', attr: { title: t.id } });
			self.createDiv({ cls: 'tree-item-inner nav-file-title-content', text: t.title || t.id });
			const flair = self.createDiv({ cls: 'tree-item-flair-outer' });
			if (t.status === 'in_progress') flair.createSpan({ cls: 'tree-item-flair', text: 'in progress' });
			flair.createSpan({ cls: 'tree-item-flair', text: `P${t.priority}` });
			self.addEventListener('click', (evt: MouseEvent) => {
				const file = this.app.vault.getAbstractFileByPath(t.path);
				if (file instanceof TFile) void this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file);
			});
		}
	}
}
