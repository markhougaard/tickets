// Runs the built main.js (npm run build first; npm test does) against the fake Obsidian in
// plugin-harness.cjs and compares the resulting vault with the committed snapshots.
// tk-bridge-settings.json was checked to be identical to tk-bridge 0.1.0's output, so it pins
// the plugin's behaviour for existing users. To update a snapshot after an intended change:
//   SETTINGS='...' node tests/plugin-harness.cjs main.js > tests/snapshots/<name>.json
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const cases: Record<string, object | null> = {
	'tk-bridge-settings': { prefix: 'mar', assignee: 'Mark Hougaard' },
	defaults: null,
	'switches-off': { syncCheckboxes: false, convertOnMove: false, titleAliases: false, folder: '/Tickets/', prefix: 'bad-' },
};

function run(settings: object | null, linkUpdate = true): unknown {
	const env = { ...process.env, SETTINGS: settings ? JSON.stringify(settings) : '', NO_LINK_UPDATE: linkUpdate ? '' : '1' };
	return JSON.parse(execFileSync(process.execPath, ['tests/plugin-harness.cjs', 'main.js'], { env, encoding: 'utf8' }));
}

describe('plugin on a fake vault', () => {
	for (const [name, settings] of Object.entries(cases)) {
		it(`matches snapshot: ${name}`, () => {
			const expected: unknown = JSON.parse(readFileSync(`tests/snapshots/${name}.json`, 'utf8'));
			assert.deepEqual(run(settings), expected);
		});
	}

	it('defaults: tix IDs, no assignee, aliases on', () => {
		const out = run(null) as { files: Record<string, string> };
		const tickets = Object.keys(out.files).filter((p) => p.startsWith('Tickets/'));
		assert.ok(tickets.length > 0 && tickets.every((p) => /^Tickets\/tix-[a-z0-9]{4}\.md$/.test(p)));
		for (const p of tickets) {
			assert.doesNotMatch(out.files[p] ?? '', /^assignee:/m);
			assert.match(out.files[p] ?? '', /^aliases: \[/m);
		}
	});

	it('converting a note fixes links even when Obsidian does not update them', () => {
		// A new vault has "Automatically update internal links" off, so renameFile leaves
		// [[Old name]] links behind. The plugin must rewrite them itself, with the same result.
		assert.deepEqual(run(null, false), run(null));
	});

	it('quotes and callouts: tickets from checklist items, "> " kept, sync both ways', () => {
		const out = run(null) as { calloutAfterTick: string; files: Record<string, string>; notices: string[] };
		const lines = (out.files['Callout.md'] ?? '').split('\n');
		assert.equal(lines[0], '> [!todo] Weekend');
		assert.match(lines[1] ?? '', /^> - \[ \] \[\[tix-[a-z0-9]{4}\|Order paint\]\]$/); // ticked, then unticked by reopening
		assert.equal(lines[2], '>   two coats');
		assert.match(lines[3] ?? '', /^> > - \[x\] \[\[tix-[a-z0-9]{4}\|Nested quote item\]\]$/);
		assert.match(lines[4] ?? '', /^> - \[ \] \[\[tix-[a-z0-9]{4}\|Call the plumber\]\]$/);
		assert.equal(out.calloutAfterTick, 'status: closed');
		const ticket = (title: string) => Object.values(out.files).find((t) => t.includes(`# ${title}\n`)) ?? '';
		assert.match(ticket('Order paint'), /two coats/);
		assert.match(ticket('Nested quote item'), /^status: closed$/m);
		assert.ok(out.notices.includes("Callout titles aren't turned into tickets"));
	});

	for (const name of ['defaults', 'switches-off']) {
		it(`${name}: block lists from Obsidian's writer go back to tk form, without fighting another plugin`, () => {
			const out = run(cases[name] ?? null) as { blockLists: Record<string, string>; notices: string[] };
			const { afterDrag, afterReblock, afterSecondDrag } = out.blockLists;
			const tkForm = (status: string) =>
				`---\nid: tix-blk1\nstatus: ${status}\ndeps: [tix-blk2]\nlinks: []\ncreated: 2026-11-30T12:00:00Z\ntype: task\npriority: 2\ntags: [garden, gate]\naliases: ["Fix: the gate"]\n---\n# Fix: the gate\n`;
			assert.equal(afterDrag, tkForm('in_progress'));
			assert.match(afterReblock ?? '', /^deps:\n {2}- tix-blk2$/m); // left alone the second time
			assert.equal(afterSecondDrag, tkForm('closed'));
			assert.equal(out.notices.filter((n) => n.includes('keeps rewriting the lists')).length, 1);
		});
	}

	it('Add dependency writes tk form and refuses duplicates, itself and loops; Start ticket sets in_progress', () => {
		const out = run(null) as { depScene: Record<string, unknown>; notices: string[] };
		const d = out.depScene;
		assert.deepEqual([d.added, d.again, d.self, d.loop], [true, false, false, false]);
		assert.match(String(d.first), /^deps: \[tix-dep2\]$/m);
		assert.match(String(d.second), /^deps: \[\]$/m); // the loop was not added
		assert.match(String(d.second), /^status: in_progress$/m);
		assert.ok(out.notices.includes('First now waits on Second'));
		assert.ok(out.notices.includes('Already waits on Second'));
		assert.ok(out.notices.includes("A ticket can't depend on itself"));
		assert.ok(out.notices.includes('Not added: it would make a loop (tix-dep2 → tix-dep1 → tix-dep2)'));
		assert.ok(out.notices.includes('Started tix-dep2'));
	});

	it('switches off: no conversion on move, ticking does not close', () => {
		const out = run(cases['switches-off'] ?? null) as { afterTick: string; calloutAfterTick: string; files: Record<string, string> };
		assert.equal(out.afterTick, 'status: open');
		assert.equal(out.calloutAfterTick, 'status: open');
		assert.ok('Tickets/Fix the gate.md' in out.files);
	});
});
