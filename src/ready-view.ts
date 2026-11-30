// Sidebar list of the tickets `tk ready` would show: in-progress tickets in their own section
// above the rest, both in tk's order, with a filter box. Rows reuse Obsidian's file-list
// classes (tree-item / nav-file); styles.css only tightens the spacing.
import { ItemView, Keymap, TFile, WorkspaceLeaf } from 'obsidian';
import { filterTickets, shortId, type TicketInfo } from './format';

export const READY_VIEW = 'tickets-ready';

export interface ReadySource {
	readyList(): Promise<TicketInfo[]>;
}

export class ReadyView extends ItemView {
	private query = '';
	private listEl!: HTMLElement;
	private tickets: TicketInfo[] = [];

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
		const el = this.contentEl;
		el.empty();
		el.addClass('tickets-ready');
		const box = el.createDiv({ cls: 'search-input-container tickets-ready-filter' });
		const input = box.createEl('input', { type: 'search', attr: { placeholder: 'Filter by title, ID or tag', spellcheck: 'false' } });
		const clear = box.createDiv({ cls: 'search-input-clear-button', attr: { 'aria-label': 'Clear' } });
		clear.toggle(false);
		input.addEventListener('input', () => {
			this.query = input.value;
			clear.toggle(!!this.query);
			this.render();
		});
		clear.addEventListener('click', () => {
			input.value = this.query = '';
			clear.toggle(false);
			this.render();
			input.focus();
		});
		this.listEl = el.createDiv();
		await this.refresh();
	}

	async refresh(): Promise<void> {
		this.tickets = await this.source.readyList();
		this.render();
	}

	private render(): void {
		const el = this.listEl;
		if (!el) return;
		el.empty();
		const shown = filterTickets(this.tickets, this.query);
		const doing = shown.filter((t) => t.status === 'in_progress');
		const ready = shown.filter((t) => t.status !== 'in_progress');

		const total = this.tickets.length;
		const started = this.tickets.filter((t) => t.status === 'in_progress').length;
		let summary = total ? `${total} ready${started ? ` · ${started} in progress` : ''}` : 'Nothing is ready.';
		if (this.query && total) summary = shown.length ? `${shown.length} of ${total} match` : 'No ready ticket matches the filter.';
		el.createDiv({ cls: 'tickets-ready-summary', text: summary });

		this.section(el, 'In progress', doing);
		this.section(el, doing.length ? 'Ready' : '', ready);
	}

	private section(parent: HTMLElement, heading: string, tickets: TicketInfo[]): void {
		if (!tickets.length) return;
		if (heading) parent.createDiv({ cls: 'tickets-ready-heading', text: heading });
		for (const t of tickets) {
			const item = parent.createDiv({ cls: 'tree-item nav-file' });
			const self = item.createDiv({ cls: 'tree-item-self is-clickable nav-file-title', attr: { title: t.title ? `${t.title} (${t.id})` : t.id } });
			self.createDiv({ cls: 'tree-item-inner nav-file-title-content', text: t.title || t.id });
			const flair = self.createDiv({ cls: 'tree-item-flair-outer' });
			if (t.title) flair.createSpan({ cls: 'tickets-ready-id', text: shortId(t.id) });
			flair.createSpan({ cls: 'tree-item-flair', text: `P${t.priority}` });
			self.addEventListener('click', (evt: MouseEvent) => {
				const file = this.app.vault.getAbstractFileByPath(t.path);
				if (file instanceof TFile) void this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file);
			});
		}
	}
}
