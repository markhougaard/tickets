// Sidebar list of the tickets `tk ready` would show: in-progress tickets in their own section
// above the rest, both in tk's order, with a filter box. Rows reuse Obsidian's file-list
// classes (tree-item / nav-file); styles.css only tightens the spacing.
import { ItemView, Keymap, TFile, WorkspaceLeaf, setIcon } from 'obsidian';
import { filterTickets, shortId, type TicketInfo } from './format';

export const READY_VIEW = 'tickets-ready';

// tk's ticket types as Lucide icons; any other type is shown as a word.
const TYPE_ICONS: Record<string, string> = {
	bug: 'bug',
	feature: 'sparkles',
	epic: 'mountain',
	task: 'square',
	chore: 'wrench',
};

export type ReadyItem = TicketInfo & { unblocks: number };

export interface ReadySource {
	readyList(): Promise<ReadyItem[]>;
}

export class ReadyView extends ItemView {
	private query = '';
	private listEl!: HTMLElement;
	private tickets: ReadyItem[] = [];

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

	private section(parent: HTMLElement, heading: string, tickets: ReadyItem[]): void {
		if (!tickets.length) return;
		if (heading) parent.createDiv({ cls: 'tickets-ready-heading', text: heading });
		for (const t of tickets) {
			const item = parent.createDiv({ cls: 'tree-item nav-file' });
			const self = item.createDiv({
				cls: 'tree-item-self is-clickable nav-file-title tickets-ready-row',
				attr: { title: t.title ? `${t.title} (${t.id})` : t.id },
			});
			const body = self.createDiv({ cls: 'tickets-ready-body' });
			body.createDiv({ cls: 'tickets-ready-title', text: t.title || t.id });
			const meta = body.createDiv({ cls: 'tickets-ready-meta' });
			const typeIcon = TYPE_ICONS[t.type];
			if (typeIcon) {
				icon(meta, typeIcon, t.type, `is-type is-${t.type}`);
				meta.appendText(' ');
			}
			const prio = meta.createSpan({ text: `P${t.priority}` });
			if (t.priority <= 1) prio.addClass('is-urgent');
			meta.appendText(` · ${shortId(t.id)}`);
			if (t.type && !typeIcon) meta.appendText(` · ${t.type}`);
			// Dependency counts as icon + number, separated by a space only: the icons are
			// separator enough. lock = depends on N (all closed, or it wouldn't be ready);
			// unlink = N unfinished tickets wait on this one.
			const n = t.deps.length;
			const counts: [string, string, number][] = [];
			if (n) counts.push(['lock', `depends on ${n} (all done)`, n]);
			if (t.unblocks) counts.push(['unlink', `blocks ${t.unblocks}`, t.unblocks]);
			counts.forEach(([name, label, count], i) => {
				meta.appendText(i ? ' ' : ' · ');
				icon(meta, name, label, 'is-count');
				meta.appendText(String(count));
			});
			self.addEventListener('click', (evt: MouseEvent) => {
				const file = this.app.vault.getAbstractFileByPath(t.path);
				if (file instanceof TFile) void this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file);
			});
		}
	}
}

function icon(parent: HTMLElement, name: string, label: string, cls = ''): void {
	const el = parent.createSpan({ cls: `tickets-ready-icon ${cls}`.trim(), attr: { 'aria-label': label, title: label } });
	setIcon(el, name);
}
