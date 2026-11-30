// The picker behind "Add dependency": open tickets, matched on title or ID.
import { App, FuzzySuggestModal, type FuzzyMatch } from 'obsidian';
import { shortId, type TicketInfo } from './format';

export class DepModal extends FuzzySuggestModal<TicketInfo> {
	constructor(app: App, private tickets: TicketInfo[], private choose: (t: TicketInfo) => void) {
		super(app);
		this.setPlaceholder('Ticket this one waits on');
		this.emptyStateText = 'No open ticket matches.';
	}

	getItems(): TicketInfo[] {
		return this.tickets;
	}

	getItemText(t: TicketInfo): string {
		return `${t.title} ${t.id}`;
	}

	renderSuggestion(match: FuzzyMatch<TicketInfo>, el: HTMLElement): void {
		const t = match.item;
		el.createDiv({ text: t.title || t.id });
		el.createDiv({ cls: 'tickets-dep-meta', text: `P${t.priority} · ${shortId(t.id)}${t.status === 'in_progress' ? ' · in progress' : ''}` });
	}

	onChooseItem(t: TicketInfo): void {
		this.choose(t);
	}
}
