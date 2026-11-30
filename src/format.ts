// Ticket file format and line helpers. No Obsidian imports, so this file can be
// unit-tested in plain Node.
//
// Ticket files are written in exactly the line format `tk` produces. Never use
// processFrontMatter on them: it re-serializes `deps: [a, b]` as a block list,
// which tk's parser can't read.

export const TYPES = ['bug', 'feature', 'task', 'epic', 'chore'] as const;
export const STATUSES = ['open', 'in_progress', 'closed'] as const;

// What may come before a list marker: blockquote or callout markers ("> ", "> > ") and
// indentation. Matched as part of the indent, so a rewritten line keeps its "> ".
const LEAD = /(?:\s*>\s?)*\s*/.source;

// `- [x] [[target#sub|alias]] ...`: the checkbox text must START with the link.
// Groups: 1 = prefix up to "[", 2 = mark, 3 = "] ", 4 = link target, 5 = #sub, 6 = |alias
export const CHECKBOX_LINK = new RegExp(
	`^(${LEAD}${/(?:[-*+]|\d+[.)]) \[/.source})${/(.)(\] +)\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/.source}`,
);
// Any wikilink or embed. Groups: 1 = "!" or "", 2 = target, 3 = #sub, 4 = |alias
export const LINK = /(!?)\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g;
// Groups: 1 = indent (with any "> "), 2 = bullet, 3 = mark, 4 = text
export const CHECKBOX = new RegExp(`^(${LEAD})${/([-*+]|\d+[.)]) \[(.)\] +(.*)$/.source}`);
// Groups: 1 = indent (with any "> "), 2 = bullet, 3 = text
export const LIST_ITEM = new RegExp(`^(${LEAD})${/([-*+]|\d+[.)])[ \t]+(.*)$/.source}`);

export interface TicketFields {
	id: string;
	title: string;
	status: string;
	deps: string[];
	tags: string[];
	type: string;
	priority: number;
	assignee?: string;
	externalRef?: string;
	parent?: string;
	machine?: string;
	body?: string;
}

// A line's text without its indent, list marker and checkbox.
export function lineContent(line: string): string {
	return line.replace(new RegExp(`^${LEAD}${/(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\[.\][ \t]+)?/.source}`), '');
}

// Leading whitespace of a string.
export function indentOf(s: string): string {
	return (s.match(new RegExp(`^${LEAD}`)) ?? [''])[0] ?? '';
}

// ---------- text helpers (line-based, to match tk's own parser) ----------

export interface FrontmatterSplit {
	lines: string[];
	end: number; // frontmatter = lines[1..end-1]
}

export function splitFm(text: string): FrontmatterSplit | null {
	const lines = text.split('\n');
	if (lines[0] !== '---') return null;
	const end = lines.indexOf('---', 1);
	if (end < 0) return null;
	return { lines, end };
}

export function getField(text: string, key: string): string | null {
	const fm = splitFm(text);
	if (!fm) return null;
	for (let i = 1; i < fm.end; i++) {
		const m = (fm.lines[i] ?? '').match(new RegExp(`^${key}:\\s*(.*)$`));
		if (m) return (m[1] ?? '').trim();
	}
	return null;
}

export function setField(text: string, key: string, value: string): string {
	const fm = splitFm(text);
	if (!fm) return text;
	const line = `${key}: ${value}`;
	for (let i = 1; i < fm.end; i++) {
		if (new RegExp(`^${key}:`).test(fm.lines[i] ?? '')) {
			if (fm.lines[i] === line) return text;
			fm.lines[i] = line;
			return fm.lines.join('\n');
		}
	}
	fm.lines.splice(fm.end, 0, line);
	return fm.lines.join('\n');
}

// List fields tk reads, and how each is written back inline.
const LIST_KEYS: Record<string, 'plain' | 'json'> = { deps: 'plain', links: 'plain', tags: 'plain', aliases: 'json' };

// One YAML scalar from a block list item: strips the quotes Obsidian adds around values
// with special characters.
function unquote(s: string): string {
	const v = s.trim();
	if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
		try {
			return String(JSON.parse(v));
		} catch {
			return v.slice(1, -1);
		}
	}
	if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
	return v;
}

// Obsidian's own frontmatter writer (the Properties panel, a Bases Kanban drag,
// processFrontMatter in other plugins) turns `deps: [a, b]` into a block list:
//   deps:
//     - a
// tk can't read that: deps vanish from `tk ready`, tags from `tk ls -T`. This puts every
// list field tk reads back on one line, and leaves every other line alone.
export function inlineLists(text: string): string {
	const fm = splitFm(text);
	if (!fm) return text;
	const front = fm.lines.slice(1, fm.end);
	const out: string[] = [];
	for (let i = 0; i < front.length; i++) {
		const line = front[i] ?? '';
		const m = line.match(/^([A-Za-z][\w-]*):[ \t]*$/);
		const style = m ? LIST_KEYS[m[1] ?? ''] : undefined;
		if (!m || !style) {
			out.push(line);
			continue;
		}
		const items: string[] = [];
		while (i + 1 < front.length) {
			const item = (front[i + 1] ?? '').match(/^[ \t]*-[ \t]+(.*)$/);
			if (!item) break;
			items.push(unquote(item[1] ?? ''));
			i++;
		}
		const vals = items.filter(Boolean);
		out.push(`${m[1]}: ${style === 'json' ? JSON.stringify(vals) : `[${vals.join(', ')}]`}`);
	}
	const result = [fm.lines[0] ?? '---', ...out, ...fm.lines.slice(fm.end)].join('\n');
	return result === text ? text : result;
}

// ---------- ready tickets (the same rules as `tk ready`) ----------

export interface TicketInfo {
	id: string;
	status: string;
	title: string;
	type: string;
	deps: string[];
	tags: string[];
	priority: number;
	path: string;
}

// A ticket's fields as tk reads them: `key: value` frontmatter lines, deps with brackets and
// spaces removed, a missing priority counted as 2, and the title from the first `# ` line.
export function ticketInfo(text: string, path = ''): TicketInfo | null {
	const id = getField(text, 'id');
	if (!id) return null;
	const list = (key: string) => (getField(text, key) ?? '').replace(/[[\]\s]/g, '').split(',').filter(Boolean);
	const deps = list('deps');
	const p = getField(text, 'priority') ?? '';
	const priority = p === '' || !Number.isFinite(Number(p)) ? 2 : Number(p);
	return {
		id, status: getField(text, 'status') ?? '', title: titleOf(text) ?? '', type: getField(text, 'type') ?? '',
		deps, tags: list('tags'), priority, path,
	};
}

// What `tk ready` lists: open or in-progress tickets whose deps are all closed. A dep that
// isn't a ticket in the folder counts as not closed. Sorted by priority, then by ID.
export function readyTickets(all: TicketInfo[]): TicketInfo[] {
	const byId = new Map<string, TicketInfo>();
	for (const t of all) byId.set(t.id, t); // like tk, a later file with the same ID wins
	const tickets = [...byId.values()];
	return tickets
		.filter((t) => (t.status === 'open' || t.status === 'in_progress') && t.deps.every((d) => byId.get(d)?.status === 'closed'))
		.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// What `tk blocked` lists: open or in-progress tickets with at least one dep that isn't
// closed (a dep that isn't a ticket in the folder counts as open). openDeps keeps only the
// deps still open, in deps order. Sorted by priority, then by ID.
export function blockedTickets(all: TicketInfo[]): (TicketInfo & { openDeps: string[] })[] {
	const byId = new Map<string, TicketInfo>();
	for (const t of all) byId.set(t.id, t);
	return [...byId.values()]
		.filter((t) => t.status === 'open' || t.status === 'in_progress')
		.map((t) => ({ ...t, openDeps: t.deps.filter((d) => byId.get(d)?.status !== 'closed') }))
		.filter((t) => t.openDeps.length > 0)
		.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ---------- dependency edits ----------

// deps with `dep` appended, in tk's inline form; the text is unchanged if it's already there.
export function addDep(text: string, dep: string): string {
	const cur = (getField(text, 'deps') ?? '').replace(/[[\]\s]/g, '').split(',').filter(Boolean);
	if (cur.includes(dep)) return text;
	return setField(text, 'deps', `[${[...cur, dep].join(', ')}]`);
}

// Making `from` depend on `to` closes a loop when `from` can already be reached from `to`
// by following deps. Returns that chain (to, ..., from), or null when there is no loop.
export function depLoop(all: TicketInfo[], from: string, to: string): string[] | null {
	const deps = new Map(all.map((t) => [t.id, t.deps]));
	const prev = new Map<string, string>([[to, '']]);
	const queue = [to];
	while (queue.length) {
		const id = queue.shift()!;
		if (id === from) {
			const path = [id];
			for (let p = prev.get(id); p; p = prev.get(p)) path.unshift(p);
			return path;
		}
		for (const d of deps.get(id) ?? []) {
			if (!prev.has(d)) {
				prev.set(d, id);
				queue.push(d);
			}
		}
	}
	return null;
}

// How many unfinished tickets wait on each ticket (list it in their deps). Closed tickets
// wait on nothing.
export function unblockCounts(all: TicketInfo[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const t of all) {
		if (t.status === 'closed') continue;
		for (const d of new Set(t.deps)) counts.set(d, (counts.get(d) ?? 0) + 1);
	}
	return counts;
}

// The part of an ID after the prefix (`mar-8djy` -> `8djy`): the prefix is nearly always the same.
export function shortId(id: string): string {
	const i = id.lastIndexOf('-');
	return i >= 0 && i < id.length - 1 ? id.slice(i + 1) : id;
}

// The Ready view's filter box: every word must appear in the title, the ID or a tag.
export function filterTickets<T extends TicketInfo>(list: T[], query: string): T[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return list;
	return list.filter((t) => {
		const hay = [t.title, t.id, ...t.tags].join(' ').toLowerCase();
		return words.every((w) => hay.includes(w));
	});
}

export function titleOf(text: string): string | null {
	const fm = splitFm(text);
	const body = fm ? fm.lines.slice(fm.end + 1) : text.split('\n');
	for (const l of body) {
		const m = l.match(/^# (.+)$/);
		if (m) return (m[1] ?? '').trim();
	}
	return null;
}

// Safe as link display text and as a title.
export function cleanTitle(s: string): string {
	return s
		.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, '$1')
		.replace(/\[\[([^\]]*)\]\]/g, '$1')
		.replace(/\|/g, '/')
		.replace(/[[\]]/g, '')
		.trim();
}

export function nowIso(): string {
	return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function flowList(v: unknown): string[] {
	if (v == null || v === '') return [];
	if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? '' : String(x))).map((s) => s.trim()).filter(Boolean);
	if (typeof v === 'object') return [];
	return String(v as string | number | boolean).replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function buildTicket(t: TicketFields, opts: { alias?: boolean } = {}): string {
	const out = ['---', `id: ${t.id}`, `status: ${t.status}`, `deps: [${t.deps.join(', ')}]`,
		'links: []', `created: ${nowIso()}`, `type: ${t.type}`, `priority: ${t.priority}`];
	if (t.assignee) out.push(`assignee: ${t.assignee}`);
	if (t.externalRef) out.push(`external-ref: ${t.externalRef}`);
	if (t.parent) out.push(`parent: ${t.parent}`);
	if (t.tags.length) out.push(`tags: [${t.tags.join(', ')}]`);
	if (t.machine) out.push(`machine: ${t.machine}`);
	if (opts.alias !== false) out.push(`aliases: ${JSON.stringify([t.title])}`);
	out.push('---', `# ${t.title}`, '');
	// tk toggles frontmatter on every bare `---` line, so never leave one in a body.
	const body = (t.body || '').replace(/^---[ \t]*$/gm, '***').trim();
	if (body) out.push(body, '');
	return out.join('\n');
}
