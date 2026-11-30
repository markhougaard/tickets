import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	CHECKBOX, CHECKBOX_LINK, LIST_ITEM, buildTicket, cleanTitle, flowList, getField, addDep, blockedTickets, depLoop, filterTickets, inlineLists, readyTickets, shortId, ticketInfo, unblockCounts,
	indentOf, lineContent, setField, splitFm, titleOf,
} from '../src/format.ts';

const ISO = /^created: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m;
const base = { id: 'tix-a1b2', title: 'Fix the gate', status: 'open', deps: [], tags: [], type: 'task', priority: 2 };

describe('buildTicket', () => {
	it('writes tk line format, with only the fields that are set', () => {
		const t = buildTicket({ ...base, body: 'From [[Plan]]' });
		assert.match(t, ISO);
		assert.equal(t.replace(ISO, 'created: X'), [
			'---', 'id: tix-a1b2', 'status: open', 'deps: []', 'links: []', 'created: X',
			'type: task', 'priority: 2', 'aliases: ["Fix the gate"]', '---', '# Fix the gate', '', 'From [[Plan]]', '',
		].join('\n'));
	});

	it('writes optional fields in tk order, lists inline', () => {
		const t = buildTicket({
			...base, deps: ['tix-0001', 'tix-0002'], tags: ['garden', 'gate'], assignee: 'Sam',
			externalRef: 'gh-12', parent: 'tix-epic', machine: 'pi4',
		});
		const keys = (splitFm(t)?.lines ?? []).slice(1, -1).map((l) => l.split(':')[0]).filter((k) => k !== '#' && k !== '');
		assert.deepEqual(keys.slice(0, 13), ['id', 'status', 'deps', 'links', 'created', 'type', 'priority',
			'assignee', 'external-ref', 'parent', 'tags', 'machine', 'aliases']);
		assert.match(t, /^deps: \[tix-0001, tix-0002\]$/m);
		assert.match(t, /^tags: \[garden, gate\]$/m);
	});

	it('leaves aliases out when asked', () => {
		assert.doesNotMatch(buildTicket(base, { alias: false }), /aliases/);
	});

	it('escapes the title in aliases as JSON', () => {
		assert.match(buildTicket({ ...base, title: 'Say "hi"' }), /^aliases: \["Say \\"hi\\""\]$/m);
	});

	it('turns bare --- in the body into *** (tk would read it as frontmatter)', () => {
		const t = buildTicket({ ...base, body: 'a\n---\nb\n---  \nc' });
		assert.equal(t.split('\n').filter((l) => /^---/.test(l)).length, 2);
		assert.match(t, /^a\n\*\*\*\nb\n\*\*\*\nc$/m);
	});
});

describe('frontmatter helpers', () => {
	const t = '---\nid: tix-1\nstatus: open\ndeps: [a, b]\n---\n# Title\n\nbody\nstatus: not frontmatter';

	it('splitFm finds the closing ---', () => {
		assert.equal(splitFm(t)?.end, 4);
		assert.equal(splitFm('no frontmatter'), null);
		assert.equal(splitFm('---\nid: x\n'), null);
	});

	it('getField reads frontmatter only', () => {
		assert.equal(getField(t, 'status'), 'open');
		assert.equal(getField(t, 'deps'), '[a, b]');
		assert.equal(getField(t, 'missing'), null);
		assert.equal(getField('status: open', 'status'), null);
	});

	it('setField replaces one line in place and keeps everything else', () => {
		const out = setField(t, 'status', 'closed');
		assert.equal(out, t.replace('status: open', 'status: closed'));
		assert.match(out, /status: not frontmatter$/);
	});

	it('setField appends a missing key before the closing ---', () => {
		assert.equal(setField(t, 'machine', 'pi4'), t.replace('deps: [a, b]\n', 'deps: [a, b]\nmachine: pi4\n'));
	});

	it('setField returns the same string when nothing changes or there is no frontmatter', () => {
		assert.equal(setField(t, 'status', 'open'), t);
		assert.equal(setField('plain', 'status', 'x'), 'plain');
	});

	it('titleOf reads the first H1 after the frontmatter', () => {
		assert.equal(titleOf(t), 'Title');
		assert.equal(titleOf('---\nx: 1\n---\nno heading'), null);
		assert.equal(titleOf('## Sub\n# Top '), 'Top');
	});
});

describe('text helpers', () => {
	it('cleanTitle strips links and characters that break link text', () => {
		assert.equal(cleanTitle('fix [[Old|shed]] light | soon'), 'fix shed light / soon');
		assert.equal(cleanTitle(' see [[Note]] [x] '), 'see Note x');
	});

	it('flowList accepts inline strings, arrays and junk', () => {
		assert.deepEqual(flowList('[a, b ,c]'), ['a', 'b', 'c']);
		assert.deepEqual(flowList(['a', ' b ', '', 3]), ['a', 'b', '3']);
		assert.deepEqual(flowList(null), []);
		assert.deepEqual(flowList(''), []);
		assert.deepEqual(flowList({ nested: true }), []);
		assert.deepEqual(flowList([{ nested: true }, 'a']), ['a']);
	});

	it('lineContent drops indent, list marker and checkbox', () => {
		assert.equal(lineContent('  - [ ] Buy cables'), 'Buy cables');
		assert.equal(lineContent('3. [x] Done'), 'Done');
		assert.equal(lineContent('* plain'), 'plain');
		assert.equal(lineContent('no marker'), 'no marker');
	});

	it('indentOf returns leading whitespace', () => {
		assert.equal(indentOf('\t  x'), '\t  ');
		assert.equal(indentOf('x'), '');
	});

	it('lineContent and indentOf treat quote and callout markers as indent', () => {
		assert.equal(lineContent('> - [ ] Order paint'), 'Order paint');
		assert.equal(lineContent('> > 2. [x] Nested'), 'Nested');
		assert.equal(lineContent('> plain'), 'plain');
		assert.equal(indentOf('>   two coats'), '>   ');
		assert.equal(indentOf('> > - x'), '> > ');
		assert.equal(indentOf('  >- x'), '  >');
	});
});

describe('line patterns', () => {
	it('CHECKBOX_LINK matches only boxes whose text starts with a link', () => {
		const m = '  - [x] [[tix-a1b2#Steps|Fix it]] later'.match(CHECKBOX_LINK);
		assert.ok(m);
		assert.equal(m[1], '  - [');
		assert.equal(m[2], 'x');
		assert.equal(m[4], 'tix-a1b2');
		assert.equal(m[5], '#Steps');
		assert.equal(m[6], '|Fix it');
		assert.ok('1) [ ] [[a]]'.match(CHECKBOX_LINK));
		assert.ok('+ [/] [[a]]'.match(CHECKBOX_LINK));
		assert.equal('- [ ] see [[a]]'.match(CHECKBOX_LINK), null);
		assert.equal('- [[a]]'.match(CHECKBOX_LINK), null);
	});

	it('CHECKBOX splits indent, bullet, mark and text', () => {
		const m = '\t12. [X] Text here'.match(CHECKBOX);
		assert.deepEqual(m?.slice(1), ['\t', '12.', 'X', 'Text here']);
		assert.equal('- [] nope'.match(CHECKBOX), null);
	});

	it('patterns accept items inside quotes and callouts, keeping the "> " in the indent', () => {
		assert.deepEqual('> - [ ] Order paint'.match(CHECKBOX)?.slice(1), ['> ', '-', ' ', 'Order paint']);
		assert.deepEqual('> >   * [x] Deep'.match(CHECKBOX)?.slice(1), ['> >   ', '*', 'x', 'Deep']);
		const m = '> - [x] [[tix-a1b2|Fix it]]'.match(CHECKBOX_LINK);
		assert.equal(m?.[1], '> - [');
		assert.equal(m?.[4], 'tix-a1b2');
		assert.deepEqual('>1. item'.match(LIST_ITEM)?.slice(1), ['>', '1.', 'item']);
		assert.equal('> [!todo] Weekend'.match(CHECKBOX), null);
		assert.equal('> plain'.match(LIST_ITEM), null);
	});

	it('LIST_ITEM splits plain list items', () => {
		assert.deepEqual('  * item'.match(LIST_ITEM)?.slice(1), ['  ', '*', 'item']);
		assert.deepEqual('3) item'.match(LIST_ITEM)?.slice(1), ['', '3)', 'item']);
		assert.equal('plain text'.match(LIST_ITEM), null);
	});
});

describe('inlineLists', () => {
	const inline = [
		'---', 'id: tix-wtyq', 'status: open', 'deps: [tix-7qto]', 'links: []', 'created: 2026-11-30T15:16:44Z',
		'type: bug', 'priority: 2', 'tags: [a, b]', 'aliases: ["Fix the gutter"]', '---', '# Fix the gutter', '',
	].join('\n');
	// What Obsidian 1.15's frontmatter writer made of it (captured in a real vault).
	const block = [
		'---', 'id: tix-wtyq', 'status: open', 'deps:', '  - tix-7qto', 'links: []', 'created: 2026-11-30T15:16:44Z',
		'type: bug', 'priority: 2', 'tags:', '  - a', '  - b', 'aliases:', '  - Fix the gutter', '---', '# Fix the gutter', '',
	].join('\n');

	it("turns Obsidian's block lists back into tk's inline form", () => {
		assert.equal(inlineLists(block), inline);
	});

	it('leaves a ticket already in tk form untouched', () => {
		assert.equal(inlineLists(inline), inline);
	});

	it('unquotes items Obsidian quoted, and keeps them as JSON in aliases', () => {
		const t = ['---', 'id: a', 'aliases:', '  - "Fix: the gate"', "  - 'it''s'", 'tags:', '- "x"', '---', ''].join('\n');
		assert.equal(inlineLists(t), ['---', 'id: a', 'aliases: ["Fix: the gate","it\'s"]', 'tags: [x]', '---', ''].join('\n'));
	});

	it('writes an empty block as [] and leaves other keys and the body alone', () => {
		const t = ['---', 'id: a', 'deps:', 'url:', '  - https://example.com', '---', 'deps:', '  - not frontmatter', ''].join('\n');
		assert.equal(inlineLists(t), ['---', 'id: a', 'deps: []', 'url:', '  - https://example.com', '---', 'deps:', '  - not frontmatter', ''].join('\n'));
	});

	it('ignores text without frontmatter', () => {
		assert.equal(inlineLists('deps:\n  - a'), 'deps:\n  - a');
	});
});

describe('ready tickets', () => {
	const t = (id: string, status: string, deps: string[] = [], priority = 2) =>
		ticketInfo(buildTicket({ id, title: `T ${id}`, status, deps, tags: [], type: 'task', priority }), `Tickets/${id}.md`)!;

	it('ticketInfo reads fields the way tk does', () => {
		const info = ticketInfo('---\nid: a\nstatus: open\ndeps: [ b ,c ]\ntags: [home, net]\n---\n# Title: here\n\n# Not this');
		assert.deepEqual(info, { id: 'a', status: 'open', title: 'Title: here', type: '', deps: ['b', 'c'], tags: ['home', 'net'], priority: 2, path: '' });
		assert.equal(ticketInfo('---\nstatus: open\n---\n# No id'), null);
	});

	it('lists open and in-progress tickets whose deps are all closed, by priority then ID', () => {
		const all = [
			t('b', 'open'), t('a', 'open'), t('c', 'in_progress', [], 1), t('d', 'closed'),
			t('e', 'open', ['d']), t('f', 'open', ['a']), t('g', 'open', ['missing']), t('h', 'done'), t('i', 'open', [], 0),
		];
		assert.deepEqual(readyTickets(all).map((x) => x.id), ['i', 'c', 'a', 'b', 'e']);
	});

	it('filterTickets matches every word against title, ID and tags, ignoring case', () => {
		const list = [
			{ ...t('mar-aaaa', 'open'), title: 'Tailscale on the pve1 host', tags: ['homelab'] },
			{ ...t('mar-bbbb', 'open'), title: 'Add VW ID3 status', tags: ['home-assistant', 'car'] },
		];
		const ids = (q: string) => filterTickets(list, q).map((x) => x.id);
		assert.deepEqual(ids(''), ['mar-aaaa', 'mar-bbbb']);
		assert.deepEqual(ids('PVE1'), ['mar-aaaa']);
		assert.deepEqual(ids('home'), ['mar-aaaa', 'mar-bbbb']); // tags
		assert.deepEqual(ids('home car'), ['mar-bbbb']);
		assert.deepEqual(ids('bbbb'), ['mar-bbbb']); // ID
		assert.deepEqual(ids('nothing'), []);
	});

	it('blockedTickets lists active tickets with an open (or missing) dep, keeping only open deps', () => {
		const all = [
			t('a', 'open'), t('b', 'closed'), t('c', 'open', ['a', 'b']), t('d', 'in_progress', ['x']),
			t('e', 'closed', ['a']), t('f', 'open', ['b']), t('g', 'open', ['a'], 0),
		];
		assert.deepEqual(blockedTickets(all).map((x) => [x.id, x.openDeps]), [['g', ['a']], ['c', ['a']], ['d', ['x']]]);
	});

	it('unblockCounts counts unfinished tickets waiting on each ticket', () => {
		const counts = unblockCounts([
			t('a', 'open'), t('b', 'open', ['a']), t('c', 'in_progress', ['a', 'b']), t('d', 'closed', ['a']), t('e', 'open', ['a', 'a']),
		]);
		assert.equal(counts.get('a'), 3); // b, c, e (d is closed; e's duplicate counts once)
		assert.equal(counts.get('b'), 1);
		assert.equal(counts.get('c'), undefined);
	});

	it('shortId drops the prefix', () => {
		assert.equal(shortId('mar-8djy'), '8djy');
		assert.equal(shortId('my-proj-ab12'), 'ab12');
		assert.equal(shortId('noprefix'), 'noprefix');
		assert.equal(shortId('odd-'), 'odd-');
	});

	it('a later ticket with the same ID wins, as in tk', () => {
		assert.deepEqual(readyTickets([t('a', 'open'), t('a', 'closed')]), []);
	});
});

describe('dependency edits', () => {
	const ticket = (deps: string) => `---\nid: a\nstatus: open\ndeps: ${deps}\nlinks: []\ntype: task\npriority: 2\n---\n# A\n`;
	const t = (id: string, deps: string[] = []) =>
		ticketInfo(buildTicket({ id, title: id, status: 'open', deps, tags: [], type: 'task', priority: 2 }))!;

	it('addDep appends in tk form, skips a duplicate and leaves other lines alone', () => {
		assert.equal(addDep(ticket('[]'), 'b'), ticket('[b]'));
		assert.equal(addDep(ticket('[b]'), 'c'), ticket('[b, c]'));
		assert.equal(addDep(ticket('[b, c]'), 'b'), ticket('[b, c]'));
	});

	it('depLoop finds the chain that a new dep would close', () => {
		const all = [t('a', ['b']), t('b', ['c']), t('c'), t('d')];
		assert.equal(depLoop(all, 'a', 'd'), null);
		assert.deepEqual(depLoop(all, 'b', 'a'), ['a', 'b']); // a waits on b already
		assert.deepEqual(depLoop(all, 'c', 'a'), ['a', 'b', 'c']); // a -> b -> c
		assert.equal(depLoop(all, 'd', 'c'), null);
	});
});
