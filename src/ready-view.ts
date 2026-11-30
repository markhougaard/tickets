// Sidebar list of what `tk ready` and `tk blocked` would show: in-progress tickets, then the
// rest of the ready ones, then the blocked ones, each in tk's order, with a filter box. Rows reuse Obsidian's file-list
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

// openDeps: deps still open (blocked tickets only). unblocks: unfinished tickets waiting on it.
export type ListItem = TicketInfo & { openDeps: string[]; unblocks: number };
export interface TicketLists {
	ready: ListItem[];
	blocked: ListItem[];
}

export interface ReadySource {
	lists(): Promise<TicketLists>;
}

export class ReadyView extends ItemView {
	private query = '';
	private listEl!: HTMLElement;
	private lists: TicketLists = { ready: [], blocked: [] };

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
		this.lists = await this.source.lists();
		this.render();
	}

	private render(): void {
		const el = this.listEl;
		if (!el) return;
		el.empty();
		const ready = filterTickets(this.lists.ready, this.query);
		const blocked = filterTickets(this.lists.blocked, this.query);
		const doing = ready.filter((t) => t.status === 'in_progress');
		const todo = ready.filter((t) => t.status !== 'in_progress');

		const total = this.lists.ready.length + this.lists.blocked.length;
		const started = this.lists.ready.filter((t) => t.status === 'in_progress').length;
		const parts = [`${this.lists.ready.length} ready`];
		if (started) parts.push(`${started} in progress`);
		if (this.lists.blocked.length) parts.push(`${this.lists.blocked.length} blocked`);
		let summary = total ? parts.join(' · ') : 'Nothing is ready.';
		if (this.query && total) {
			const n = ready.length + blocked.length;
			summary = n ? `${n} of ${total} match` : 'No ticket matches the filter.';
		}
		el.createDiv({ cls: 'tickets-ready-summary', text: summary });

		this.section(el, 'In progress', doing);
		this.section(el, doing.length ? 'Ready' : '', todo);
		this.section(el, 'Blocked', blocked);
	}

	private section(parent: HTMLElement, heading: string, tickets: ListItem[]): void {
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
			// separator enough. Red locked padlock: waiting on N open deps (blocked tickets).
			// Green open padlock: N deps, all closed. Orange key: unlocks N unfinished tickets that wait on this.
			const n = t.deps.length;
			const open = t.openDeps.length;
			const counts: [string, string, number, string][] = [];
			if (open) counts.push(['lock', `waiting on ${open}: ${t.openDeps.join(', ')}`, open, 'is-blocked']);
			else if (n) counts.push(['lock-open', `depends on ${n}, all done`, n, 'is-resolved']);
			if (t.unblocks) counts.push(['key-round', `unlocks ${t.unblocks}`, t.unblocks, 'is-key']);
			counts.forEach(([name, label, count, cls], i) => {
				meta.appendText(i ? ' ' : ' · ');
				icon(meta, name, label, `is-count ${cls}`.trim());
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
