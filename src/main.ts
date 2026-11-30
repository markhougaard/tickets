/*
 * Tickets: glue between Obsidian notes and `tk` tickets in a folder.
 *
 * - Command "Create ticket(s) from selection, line or checklist":
 *   words selected inside a line become [[<id>|words]] in place; a plain line
 *   under the cursor becomes `- [ ] [[<id>|line]]`; otherwise each selected
 *   `- [ ] text` becomes `- [ ] [[<id>|text]]`. Indented non-checkbox lines
 *   under an item become the ticket description.
 * - Moving a note into the tickets folder (or command "Convert note to ticket")
 *   turns it into a ticket: tk frontmatter, `# Title`, renamed to <id>.md, and
 *   links to it rewritten as [[<id>|Title]].
 * - Two-way sync: ticking a checkbox that starts with a ticket link closes the
 *   ticket, unticking reopens it; a ticket whose status changes (e.g. via
 *   `tk close`) ticks/unticks every such checkbox.
 * - Every ticket carries `aliases: ["<title>"]` so the quick switcher finds it.
 *
 * No Node APIs, so it runs on mobile too.
 */
import { Editor, Keymap, MarkdownView, Notice, Plugin, TAbstractFile, TFile, normalizePath, parseYaml } from 'obsidian';
import {
	CHECKBOX, CHECKBOX_LINK, LINK, LIST_ITEM, STATUSES, TYPES,
	TicketInfo, addDep, blockedTickets, buildTicket, depLoop, cleanTitle, flowList, getField, indentOf, inlineLists, lineContent, readyTickets, setField, splitFm, ticketInfo, titleOf, unblockCounts,
} from './format';
import { DepModal } from './dep-modal';
import { READY_VIEW, ReadyView, type ListItem, type TicketLists } from './ready-view';
import { DEFAULT_SETTINGS, TicketsSettings, TicketsSettingTab, isValidPrefix, sanitize } from './settings';

type BoxState = Map<string, boolean>; // ticketPath -> checked

const HOVER_SOURCE = 'tickets';
const PILL_KEYS = new Set(['deps', 'links']);

export default class TicketsPlugin extends Plugin {
	settings!: TicketsSettings;
	boxState = new Map<string, BoxState>(); // notePath -> state
	busy = new Set<string>();              // paths being converted
	tkFixed = new Map<string, string>();   // ticket path -> text last written by keepTkFormat
	tkFightNoticed = new Set<string>();    // ticket paths already warned about a format fight
	readyTimer = 0;                        // debounces Ready view refreshes
	queue: Promise<unknown> = Promise.resolve();

	async onload() {
		const saved = (await this.loadData()) as Partial<TicketsSettings> | null;
		this.settings = sanitize(Object.assign({}, DEFAULT_SETTINGS, saved));

		this.addSettingTab(new TicketsSettingTab(this.app, this));

		this.registerView(READY_VIEW, (leaf) => new ReadyView(leaf, this));
		this.addRibbonIcon('list-checks', 'Open ready list', () => void this.openReadyView());
		this.register(() => window.clearTimeout(this.readyTimer));

		this.addCommand({
			id: 'create-from-selection',
			icon: 'square-check-big',
			name: 'Create ticket(s) from selection, line or checklist',
			editorCallback: (editor: Editor, view) => {
				const file = view.file;
				if (file) void this.enqueue(() => this.createFromChecklist(editor, file));
			},
		});
		this.addCommand({
			id: 'convert-note-to-ticket',
			icon: 'ticket',
			name: 'Convert this note to a ticket',
			checkCallback: (checking: boolean) => {
				const f = this.app.workspace.getActiveFile();
				if (!f || f.extension !== 'md') return false;
				if (!checking) void this.enqueue(() => this.convert(f));
				return true;
			},
		});
		this.addCommand({
			id: 'add-dependency',
			icon: 'lock',
			name: 'Add dependency',
			checkCallback: (checking: boolean) => {
				const file = this.targetTicket();
				if (!file) return false;
				if (!checking) void this.enqueue(() => this.pickDependency(file));
				return true;
			},
		});
		this.addCommand({
			id: 'start-ticket',
			icon: 'play',
			name: 'Start ticket',
			checkCallback: (checking: boolean) => {
				const file = this.targetTicket();
				if (!file) return false;
				if (!checking) void this.enqueue(() => this.startTicket(file));
				return true;
			},
		});
		this.addCommand({
			id: 'open-ready-view',
			icon: 'list-checks',
			name: 'Open ready list',
			callback: () => void this.openReadyView(),
		});
		this.addCommand({
			id: 'sync-checkboxes',
			icon: 'refresh-cw',
			name: 'Sync ticket checkboxes from ticket status',
			callback: () => void this.enqueue(() => this.reconcileAll(true)),
		});
		this.addCommand({
			id: 'backfill-aliases',
			icon: 'tags',
			name: 'Add title aliases to every ticket',
			callback: () => void this.enqueue(() => this.backfillAliases()),
		});

		// Ticket IDs under deps / links in the Properties panel open their ticket on click and
		// preview on hover (Settings > Page preview > Tickets). The file keeps plain IDs for tk.
		this.registerHoverLinkSource(HOVER_SOURCE, { display: 'Tickets', defaultMod: true });
		this.registerDomEvent(document, 'click', (evt) => this.onPillClick(evt), { capture: true });
		this.registerDomEvent(document, 'mouseover', (evt) => this.onPillHover(evt));

		this.app.workspace.onLayoutReady(() => {
			this.registerEvent(this.app.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
				const oldDir = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : '';
				if (this.inFolder(file) || oldDir === this.settings.folder) this.refreshReady();
				if (this.settings.convertOnMove && file instanceof TFile && this.inFolder(file) && oldDir !== this.settings.folder && !this.busy.has(file.path)) {
					void this.enqueue(() => this.convert(file, true));
				} else if (this.boxState.has(oldPath)) {
					this.boxState.set(file.path, this.boxState.get(oldPath)!);
					this.boxState.delete(oldPath);
				}
			}));
			// Mark note views that show a ticket, so styles.css can style their dep pills as links.
			const markTickets = () => {
				for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
					if (leaf.view instanceof MarkdownView) leaf.view.containerEl.toggleClass('tickets-is-ticket', this.inFolder(leaf.view.file));
				}
			};
			this.registerEvent(this.app.workspace.on('file-open', markTickets));
			this.registerEvent(this.app.workspace.on('layout-change', markTickets));
			markTickets();
			this.registerEvent(this.app.vault.on('delete', (file: TAbstractFile) => {
				if (this.inFolder(file)) this.refreshReady();
			}));
			this.registerEvent(this.app.metadataCache.on('changed', (file: TFile, data: string) => {
				if (this.inFolder(file)) this.refreshReady();
				if (file.extension !== 'md' || this.busy.has(file.path)) return;
				if (this.inFolder(file)) void this.enqueue(() => this.onTicketChanged(file, data));
				else if (this.settings.syncCheckboxes) void this.enqueue(() => this.onNoteChanged(file, data));
			}));
			// Let the link index settle, then align checkboxes with ticket status.
			if (this.settings.syncCheckboxes) {
				const timer = window.setTimeout(() => void this.enqueue(() => this.reconcileAll(false)), 3000);
				this.register(() => window.clearTimeout(timer));
			}
		});
	}

	enqueue(fn: () => Promise<unknown>): Promise<unknown> {
		this.queue = this.queue.then(fn).catch((e: unknown) => {
			console.error('[tickets]', e);
			new Notice(`Tickets: ${e instanceof Error ? e.message : String(e)}`);
		});
		return this.queue;
	}

	// ---------- ready view ----------

	async allTickets(): Promise<TicketInfo[]> {
		const all: TicketInfo[] = [];
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (!this.inFolder(f)) continue;
			const t = ticketInfo(await this.app.vault.cachedRead(f), f.path);
			if (t) all.push(t);
		}
		return all;
	}

	async lists(): Promise<TicketLists> {
		const all = await this.allTickets();
		const unblocks = unblockCounts(all);
		const add = (t: TicketInfo & { openDeps?: string[] }): ListItem => ({ ...t, openDeps: t.openDeps ?? [], unblocks: unblocks.get(t.id) ?? 0 });
		return { ready: readyTickets(all).map(add), blocked: blockedTickets(all).map(add) };
	}

	// ---------- clickable dep pills ----------

	// The ticket a Properties-panel pill under deps or links names, with the note it's shown in.
	pillTicket(evt: MouseEvent): { ticket: TFile; pill: HTMLElement; source: TFile; view: MarkdownView } | null {
		const target = evt.target;
		if (!(target instanceof HTMLElement)) return null;
		const pill = target.closest<HTMLElement>('.multi-select-pill-content');
		const key = pill?.closest('.metadata-property')?.getAttribute('data-property-key');
		if (!pill || !key || !PILL_KEYS.has(key)) return null;
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !view.containerEl.contains(pill) || !this.inFolder(view.file)) continue;
			const ticket = this.resolveTicket((pill.textContent ?? '').trim(), view.file.path);
			return ticket ? { ticket, pill, source: view.file, view } : null;
		}
		return null;
	}

	onPillClick(evt: MouseEvent): void {
		const hit = this.pillTicket(evt);
		if (!hit) return;
		evt.preventDefault();
		evt.stopPropagation();
		void this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(hit.ticket);
	}

	onPillHover(evt: MouseEvent): void {
		const hit = this.pillTicket(evt);
		if (!hit) return;
		this.app.workspace.trigger('hover-link', {
			event: evt,
			source: HOVER_SOURCE,
			hoverParent: hit.view,
			targetEl: hit.pill,
			linktext: hit.ticket.path,
			sourcePath: hit.source.path,
		});
	}

	// ---------- add dependency / start ticket ----------

	// The ticket open in the editor, or else the first ticket linked on the cursor's line.
	targetTicket(): TFile | null {
		const active = this.app.workspace.getActiveFile();
		const notePath = active?.path;
		if (this.inFolder(active)) return active;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!notePath || !view) return null;
		const line = view.editor.getLine(view.editor.getCursor().line);
		for (const m of line.matchAll(LINK)) {
			const t = this.resolveTicket(m[2] ?? '', notePath);
			if (t) return t;
		}
		return null;
	}

	async pickDependency(file: TFile): Promise<void> {
		const all = await this.allTickets();
		const self = all.find((t) => t.path === file.path);
		if (!self) return void new Notice('Not a ticket');
		const choices = all.filter((t) => t.id !== self.id && t.status !== 'closed' && !self.deps.includes(t.id));
		if (!choices.length) return void new Notice('No other open ticket to depend on');
		new DepModal(this.app, choices, (t) => void this.enqueue(() => this.addDependency(file, t.id))).open();
	}

	// Make the ticket in `file` wait on `dep`. Refuses itself, and anything that would close a
	// loop of deps; leaves an existing dep alone. Returns whether deps changed.
	async addDependency(file: TFile, dep: string): Promise<boolean> {
		const all = await this.allTickets();
		const self = all.find((t) => t.path === file.path);
		if (!self) return false;
		if (dep === self.id) {
			new Notice("A ticket can't depend on itself");
			return false;
		}
		const loop = depLoop(all, self.id, dep);
		if (loop) {
			new Notice(`Not added: it would make a loop (${[self.id, ...loop].join(' → ')})`);
			return false;
		}
		let changed = false;
		await this.app.vault.process(file, (t) => {
			const out = addDep(t, dep);
			changed = out !== t;
			return out;
		});
		const depTitle = all.find((t) => t.id === dep)?.title || dep;
		new Notice(changed ? `${self.title || self.id} now waits on ${depTitle}` : `Already waits on ${depTitle}`);
		return changed;
	}

	async startTicket(file: TFile): Promise<void> {
		let before = '';
		await this.app.vault.process(file, (t) => {
			before = getField(t, 'status') ?? '';
			return before === 'in_progress' ? t : setField(t, 'status', 'in_progress');
		});
		new Notice(before === 'in_progress' ? 'Already in progress' : `Started ${file.basename}`);
	}

	async openReadyView(): Promise<void> {
		const ws = this.app.workspace;
		let leaf = ws.getLeavesOfType(READY_VIEW)[0];
		if (!leaf) {
			leaf = ws.getRightLeaf(false) ?? ws.getLeaf(true);
			await leaf.setViewState({ type: READY_VIEW, active: true });
		}
		await ws.revealLeaf(leaf);
	}

	// Ticket edits come in bursts (a conversion, a sync pass), so refresh once they settle.
	refreshReady(): void {
		window.clearTimeout(this.readyTimer);
		this.readyTimer = window.setTimeout(() => {
			for (const leaf of this.app.workspace.getLeavesOfType(READY_VIEW)) {
				if (leaf.view instanceof ReadyView) void leaf.view.refresh();
			}
		}, 300);
	}

	inFolder(file: TAbstractFile | null): file is TFile {
		return file instanceof TFile && file.extension === 'md' && !!file.parent && file.parent.path === this.settings.folder;
	}

	resolveTicket(linkpath: string, sourcePath: string): TFile | null {
		const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		return this.inFolder(dest) ? dest : null;
	}

	newId(): string {
		const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
		for (;;) {
			let h = '';
			for (let i = 0; i < 4; i++) h += chars[Math.floor(Math.random() * chars.length)];
			const id = `${this.settings.prefix}-${h}`;
			if (!this.app.vault.getAbstractFileByPath(normalizePath(`${this.settings.folder}/${id}.md`))) return id;
		}
	}

	// Map(ticketPath -> checked) for checkbox lines in a note that start with a ticket link.
	scanNote(text: string, notePath: string): BoxState {
		const res: BoxState = new Map();
		for (const line of text.split('\n')) {
			const m = line.match(CHECKBOX_LINK);
			if (!m) continue;
			const t = this.resolveTicket(m[4] ?? '', notePath);
			if (t && !res.has(t.path)) res.set(t.path, m[2] === 'x' || m[2] === 'X');
		}
		return res;
	}

	// ---------- checklist -> tickets ----------

	// Deeper-indented, non-checkbox lines directly below line i are its description.
	descriptionBelow(editor: Editor, i: number, indentLen: number): string {
		const desc: string[] = [];
		for (let j = i + 1; j < editor.lineCount(); j++) {
			const l = editor.getLine(j);
			if (!l.trim() || indentOf(l).length <= indentLen || CHECKBOX.test(l)) break;
			desc.push(l);
		}
		if (!desc.length) return '';
		const minInd = Math.min(...desc.map((l) => indentOf(l).length));
		return desc.map((l) => l.slice(minInd)).join('\n');
	}

	async newTicket(file: TFile, title: string, checked: boolean, descText: string): Promise<{ id: string; path: string }> {
		const folder = this.settings.folder;
		if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		const id = this.newId();
		const path = normalizePath(`${folder}/${id}.md`);
		const srcLink = `[[${this.app.metadataCache.fileToLinktext(file, path)}]]`;
		await this.app.vault.create(path, buildTicket({
			id, title, status: checked ? 'closed' : 'open', deps: [], tags: [],
			type: this.settings.type, priority: this.settings.priority, assignee: this.settings.assignee,
			body: `From ${srcLink}${descText ? '\n\n' + descText : ''}`,
		}, { alias: this.settings.titleAliases }));
		return { id, path };
	}

	recordBox(notePath: string, ticketPath: string, checked: boolean) {
		if (!this.boxState.has(notePath)) this.boxState.set(notePath, new Map());
		this.boxState.get(notePath)!.set(ticketPath, checked);
	}

	// One hotkey, three cases:
	//  1. words selected inside a line -> replaced in place by [[id|words]] (no checkbox)
	//  2. cursor on (or whole selection of) one plain line -> line becomes - [ ] [[id|line]]
	//  3. otherwise -> every unlinked checkbox line in the selection becomes a ticket
	async createFromChecklist(editor: Editor, file: TFile): Promise<void> {
		const fromC = editor.getCursor('from');
		const toC = editor.getCursor('to');

		if (fromC.line === toC.line) {
			const i = fromC.line;
			const line = editor.getLine(i);
			const sel = editor.getSelection();

			const selText = lineContent(sel.trim()).trim();
			if (selText && selText !== lineContent(line).trim()) {
				const title = cleanTitle(selText);
				if (!title) return void new Notice('Nothing to turn into a ticket in the selection');
				const { id } = await this.newTicket(file, title, false, '');
				const lead = indentOf(sel);
				const trail = (sel.match(/\s*$/) ?? [''])[0];
				editor.replaceSelection(`${lead}[[${id}|${title}]]${trail}`);
				return void new Notice(`Created ticket ${id}`);
			}

			if (!CHECKBOX.test(line)) {
				const indent = indentOf(line); // includes any "> " of a quote or callout
				const rest = line.slice(indent.length).trim();
				if (!rest) return void new Notice('Nothing to turn into a ticket on this line');
				if (/^#{1,6}\s/.test(rest)) return void new Notice("Headings aren't turned into tickets");
				if (/^\[![^\]]*\]/.test(rest)) return void new Notice("Callout titles aren't turned into tickets");
				const m = line.match(LIST_ITEM);
				const bullet = m ? m[2] : '-';
				const text = m ? (m[3] ?? '') : rest;
				if (text.startsWith('[[')) return void new Notice('This line already starts with a link');
				const title = cleanTitle(text);
				if (!title) return void new Notice('Nothing to turn into a ticket on this line');
				const { id, path } = await this.newTicket(file, title, false, this.descriptionBelow(editor, i, indent.length));
				editor.setLine(i, `${indent}${bullet} [ ] [[${id}|${title}]]`);
				this.recordBox(file.path, path, false);
				return void new Notice(`Created ticket ${id}`);
			}
		}

		let n = 0;
		for (let i = fromC.line; i <= toC.line; i++) {
			const m = editor.getLine(i).match(CHECKBOX);
			if (!m || (m[4] ?? '').startsWith('[[')) continue;
			const indent = m[1] ?? '';
			const bullet = m[2] ?? '-';
			const mark = m[3] ?? ' ';
			const title = cleanTitle(m[4] ?? '');
			if (!title) continue;
			const checked = mark === 'x' || mark === 'X';
			const { id, path } = await this.newTicket(file, title, checked, this.descriptionBelow(editor, i, indent.length));
			editor.setLine(i, `${indent}${bullet} [${mark}] [[${id}|${title}]]`);
			this.recordBox(file.path, path, checked);
			n++;
		}
		new Notice(n ? `Created ${n} ticket${n > 1 ? 's' : ''}` : 'No unlinked checklist items in the selection');
	}

	// ---------- note -> ticket ----------

	async convert(file: TFile, viaMove = false): Promise<void> {
		const vault = this.app.vault;
		const text = await vault.read(file);
		if (getField(text, 'id')) {
			if (!viaMove) new Notice('Already a ticket');
			return;
		}
		let fm: Record<string, unknown> = {};
		let body = text;
		const split = splitFm(text);
		if (split) {
			try {
				const parsed: unknown = parseYaml(split.lines.slice(1, split.end).join('\n'));
				fm = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
			} catch {
				fm = {};
			}
			body = split.lines.slice(split.end + 1).join('\n');
		}
		let title = file.basename;
		const h1 = body.match(/^# (.+)$/m);
		if (h1) {
			title = h1[1] ?? title;
			body = body.replace(/^# .+\n?/m, '');
		}
		title = cleanTitle(title);

		// Frontmatter scalars only; a nested object or list isn't a usable value here.
		const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
		const prioNum = Number(fm.priority);
		const prio = Number.isInteger(prioNum) && prioNum >= 0 && prioNum <= 4 ? prioNum : this.settings.priority;
		const status = str(fm.status);
		const type = str(fm.type);
		const id = this.newId();
		const target = normalizePath(`${this.settings.folder}/${id}.md`);
		const oldPath = file.path;
		const sources = Object.entries(this.app.metadataCache.resolvedLinks)
			.filter(([src, targets]) => targets[oldPath] && src !== oldPath)
			.map(([src]) => src);
		// The link texts that point at this note, per linking note. renameFile only rewrites
		// links when "Automatically update internal links" is on (off in a new vault), so
		// afterwards these are how the old links are recognised.
		const oldLinks = new Map<string, Set<string>>();
		for (const src of sources) {
			const sf = vault.getAbstractFileByPath(src);
			if (!(sf instanceof TFile)) continue;
			const lps = new Set<string>();
			for (const m of (await vault.read(sf)).matchAll(LINK)) {
				const lp = m[2] ?? '';
				if (this.app.metadataCache.getFirstLinkpathDest(lp, src)?.path === oldPath) lps.add(lp);
			}
			oldLinks.set(src, lps);
		}

		this.busy.add(oldPath);
		this.busy.add(target);
		try {
			// Vault.process: atomic, as Obsidian's guidelines ask for background edits.
			const ticketText = buildTicket({
				id, title, body,
				status: (STATUSES as readonly string[]).includes(status) ? status : 'open',
				type: (TYPES as readonly string[]).includes(type) ? type : this.settings.type,
				priority: prio,
				assignee: str(fm.assignee) || this.settings.assignee,
				externalRef: str(fm['external-ref']),
				parent: str(fm.parent),
				tags: flowList(fm.tags),
				deps: flowList(fm.deps),
				machine: str(fm.machine),
			}, { alias: this.settings.titleAliases });
			await vault.process(file, () => ticketText);
			if (!this.app.vault.getAbstractFileByPath(this.settings.folder)) await vault.createFolder(this.settings.folder);
			await this.app.fileManager.renameFile(file, target); // updates links (alwaysUpdateLinks)
		} finally {
			this.busy.delete(oldPath);
			this.busy.delete(target);
		}

		// Point every link at [[<id>]] (Obsidian may already have) and give plain links the
		// title as display text. Existing display text and embeds keep their form.
		for (const src of sources) {
			const sf = vault.getAbstractFileByPath(src);
			if (!(sf instanceof TFile)) continue;
			const old = oldLinks.get(src) ?? new Set<string>();
			const linktext = this.app.metadataCache.fileToLinktext(file, src);
			await vault.process(sf, (t) => {
				const out = t.replace(LINK, (m: string, bang: string, lp: string, sub?: string, alias?: string) => {
					if (!old.has(lp) && this.resolveTicket(lp, src) !== file) return m;
					const shown = alias ?? (bang ? '' : `|${title}`);
					return `${bang}[[${linktext}${sub ?? ''}${shown}]]`;
				});
				this.boxState.set(src, this.scanNote(out, src));
				return out;
			});
		}
		new Notice(`Ticket ${id}: ${title}`);
	}

	// ---------- sync ----------

	async onNoteChanged(file: TFile, text: string): Promise<void> {
		const cur = this.scanNote(text, file.path);
		const prev = this.boxState.get(file.path);
		if (!cur.size && !prev) return;
		this.boxState.set(file.path, cur);
		if (!prev) return; // first sighting: record only, act on later changes
		for (const [tp, checked] of cur) {
			if (!prev.has(tp) || prev.get(tp) === checked) continue;
			const tf = this.app.vault.getAbstractFileByPath(tp);
			if (!(tf instanceof TFile)) continue;
			await this.app.vault.process(tf, (t) => {
				const status = getField(t, 'status');
				if (checked && status !== 'closed') return setField(t, 'status', 'closed');
				if (!checked && status === 'closed') return setField(t, 'status', 'open');
				return t;
			});
		}
	}

	async onTicketChanged(file: TFile, text: string): Promise<void> {
		if (!getField(text, 'id')) return;
		text = await this.keepTkFormat(file, text);
		if (this.settings.titleAliases) await this.ensureAlias(file, text);
		if (this.settings.syncCheckboxes) await this.pushStatus(file, getField(text, 'status') === 'closed');
	}

	// Set every `- [?] [[ticket...]]` box in linking notes to match the ticket.
	async pushStatus(ticket: TFile, closed: boolean): Promise<void> {
		const want = (tp: string) => (tp === ticket.path ? closed : null);
		for (const [src, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
			if (!targets[ticket.path]) continue;
			const sf = this.app.vault.getAbstractFileByPath(src);
			if (!(sf instanceof TFile) || this.inFolder(sf)) continue;
			const text = await this.app.vault.read(sf);
			const out = this.applyBoxes(text, src, want);
			if (out !== text) {
				await this.app.vault.process(sf, (t) => this.applyBoxes(t, src, want));
			}
			const state = this.boxState.get(src) || new Map<string, boolean>();
			if (state.has(ticket.path) || out !== text) state.set(ticket.path, closed);
			this.boxState.set(src, this.scanNote(out, src));
		}
	}

	// want(ticketPath) -> true (tick) | false (untick) | null (leave). Only flips x <-> space,
	// so other markers like [/] or [-] are left alone while the ticket is open.
	applyBoxes(text: string, src: string, want: (ticketPath: string) => boolean | null): string {
		return text.split('\n').map((line) => {
			const m = line.match(CHECKBOX_LINK);
			if (!m) return line;
			const prefix = m[1] ?? '';
			const t = this.resolveTicket(m[4] ?? '', src);
			const w = t ? want(t.path) : null;
			if (w === null) return line;
			const isX = m[2] === 'x' || m[2] === 'X';
			if (w && !isX) return prefix + 'x' + line.slice(prefix.length + 1);
			if (!w && isX) return prefix + ' ' + line.slice(prefix.length + 1);
			return line;
		}).join('\n');
	}

	// Ticket status wins: used at startup, when edits may have happened elsewhere.
	async reconcileAll(verbose: boolean): Promise<void> {
		const status = new Map<string, boolean | null>();
		let changed = 0;
		for (const [src, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
			const ticketPaths = Object.keys(targets).filter((p) => p.startsWith(this.settings.folder + '/'));
			const sf = this.app.vault.getAbstractFileByPath(src);
			if (!ticketPaths.length || !(sf instanceof TFile) || this.inFolder(sf)) continue;
			for (const tp of ticketPaths) {
				if (status.has(tp)) continue;
				const tf = this.app.vault.getAbstractFileByPath(tp);
				status.set(tp, tf instanceof TFile ? getField(await this.app.vault.cachedRead(tf), 'status') === 'closed' : null);
			}
			const want = (tp: string) => (status.has(tp) ? status.get(tp)! : null);
			const text = await this.app.vault.read(sf);
			const out = this.applyBoxes(text, src, want);
			this.boxState.set(src, this.scanNote(out, src));
			if (out !== text) {
				await this.app.vault.process(sf, (t) => this.applyBoxes(t, src, want));
				changed++;
			}
		}
		if (verbose) new Notice(`Tickets: ${changed} note${changed === 1 ? '' : 's'} updated`);
	}

	// Put block lists in a ticket's frontmatter back into tk's inline form (see inlineLists).
	// Returns the text the ticket now has. If the only difference from what this method last
	// wrote is the list style, another plugin is turning the lists back into blocks: back off
	// instead of fighting it, and say so once.
	async keepTkFormat(file: TFile, text: string): Promise<string> {
		const fixed = inlineLists(text);
		if (fixed === text) return text;
		if (this.tkFixed.get(file.path) === fixed) {
			if (!this.tkFightNoticed.has(file.path)) {
				this.tkFightNoticed.add(file.path);
				new Notice(`Tickets: something keeps rewriting the lists in ${file.basename} as block lists, which tk can't read. Left as is.`);
			}
			return text;
		}
		let out = text;
		await this.app.vault.process(file, (t) => (out = inlineLists(t)));
		this.tkFixed.set(file.path, out);
		return out;
	}

	async ensureAlias(file: TFile, text: string): Promise<boolean> {
		const title = titleOf(text);
		if (!title) return false;
		const want = JSON.stringify([title]);
		const cur = getField(text, 'aliases');
		if (cur === want) return false;
		if (cur === '') return false; // block-style list written by hand: leave it
		await this.app.vault.process(file, (t) => setField(t, 'aliases', want));
		return true;
	}

	async backfillAliases(): Promise<void> {
		let n = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (!this.inFolder(f)) continue;
			const text = await this.app.vault.read(f);
			if (getField(text, 'id') && (await this.ensureAlias(f, text))) n++;
		}
		new Notice(`Tickets: aliases added/updated on ${n} ticket${n === 1 ? '' : 's'}`);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	// Called by the settings tab. Ignores values that don't validate (e.g. a prefix
	// half-typed as "ab-") instead of silently replacing them with defaults.
	async updateSetting(key: keyof TicketsSettings, value: unknown): Promise<void> {
		if (key === 'prefix' && !isValidPrefix(value)) return;
		this.settings = sanitize({ ...this.settings, [key]: value });
		await this.saveSettings();
	}
}
