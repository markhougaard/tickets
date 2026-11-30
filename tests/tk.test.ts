// Checks that the tk command-line tool reads what buildTicket writes, and that setField/getField
// read what tk writes. Skipped when tk isn't on PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { addDep, blockedTickets, buildTicket, getField, readyTickets, setField, ticketInfo } from '../src/format.ts';

function hasTk(): boolean {
	try {
		execFileSync('tk', ['help'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

describe('tk compatibility', { skip: !hasTk() && 'tk not installed' }, () => {
	const dir = mkdtempSync(join(tmpdir(), 'tickets-tk-'));
	const tdir = join(dir, '.tickets');
	mkdirSync(tdir);
	const tk = (...args: string[]) => execFileSync('tk', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, TICKETS_DIR: tdir } });
	const write = (id: string, fields: Partial<Parameters<typeof buildTicket>[0]>) =>
		writeFileSync(join(tdir, `${id}.md`), buildTicket({
			id, title: id, status: 'open', deps: [], tags: [], type: 'task', priority: 2, ...fields,
		}));

	write('tix-aaaa', { title: 'First', tags: ['x'], body: 'From [[Plan]]\n---\nmore' });
	write('tix-bbbb', { title: 'Second', deps: ['tix-aaaa'], parent: 'tix-epic', assignee: 'Sam' });
	write('tix-epic', { title: 'Epic', type: 'epic', deps: ['tix-aaaa', 'tix-bbbb'] });

	it('tk ready and tk blocked see the deps', () => {
		assert.match(tk('ready'), /^tix-aaaa\s+\[P2\]\[open\] - First$/m);
		assert.doesNotMatch(tk('ready'), /tix-bbbb/);
		assert.match(tk('blocked'), /tix-bbbb.*<- \[tix-aaaa\]/);
	});

	it('tk show reads title and body; the body --- did not break the frontmatter', () => {
		const out = tk('show', 'tix-aaaa');
		assert.match(out, /^# First$/m);
		assert.match(out, /^\*\*\*$/m);
		assert.match(tk('ready', '-T', 'x'), /tix-aaaa/);
		assert.match(tk('ready', '-a', 'Sam') + tk('blocked', '-a', 'Sam'), /tix-bbbb/);
	});

	it('tk close is read by getField, and setField is read by tk', () => {
		tk('close', 'tix-aaaa');
		const a = readFileSync(join(tdir, 'tix-aaaa.md'), 'utf8');
		assert.equal(getField(a, 'status'), 'closed');
		assert.match(tk('ready'), /tix-bbbb/);
		const b = join(tdir, 'tix-bbbb.md');
		writeFileSync(b, setField(readFileSync(b, 'utf8'), 'status', 'closed'));
		assert.match(tk('closed'), /tix-bbbb/);
	});

	it('tk add-note keeps the aliases line and frontmatter intact', () => {
		tk('add-note', 'tix-epic', 'a note');
		const e = readFileSync(join(tdir, 'tix-epic.md'), 'utf8');
		assert.equal(getField(e, 'aliases'), '["Epic"]');
		assert.equal(getField(e, 'deps'), '[tix-aaaa, tix-bbbb]');
		assert.match(e, /## Notes\n\n\*\*\d{4}-\d{2}-\d{2}T[\d:]+Z\*\*\n\na note/);
	});

	it("the plugin's ready and blocked lists are exactly what tk ready and tk blocked print", () => {
		const rdir = mkdtempSync(join(tmpdir(), 'tickets-ready-'));
		const put = (id: string, status: string, priority: number, deps: string[] = [], title = `Ticket ${id}`) =>
			writeFileSync(join(rdir, `${id}.md`), buildTicket({ id, title, status, deps, tags: [], type: 'task', priority }));
		put('r-a', 'open', 2);
		put('r-b', 'in_progress', 1);
		put('r-c', 'closed', 2);
		put('r-d', 'open', 2, ['r-c']);
		put('r-e', 'open', 2, ['r-a']);
		put('r-f', 'open', 2, ['r-zz']);
		put('r-g', 'open', 0, ['r-c', 'r-h']);
		put('r-h', 'closed', 3);
		put('r-j', 'open', 2, [], 'Fix: the gate');
		put('r-k', 'done', 2);
		put('r-l', 'open', 4);
		writeFileSync(join(rdir, 'r-i.md'), '---\nid: r-i\nstatus: open\ndeps: []\nlinks: []\ntype: task\n---\n# No priority line\n');
		const all = readdirSync(rdir).map((f) => ticketInfo(readFileSync(join(rdir, f), 'utf8'), f)!);
		const mine = readyTickets(all).map((t) => `${t.id.padEnd(8)} [P${t.priority}][${t.status}] - ${t.title}\n`).join('');
		const theirs = execFileSync('tk', ['ready'], { cwd: dir, encoding: 'utf8', env: { ...process.env, TICKETS_DIR: rdir } });
		assert.equal(mine, theirs);
		assert.ok(mine.split('\n').length > 6); // the case isn't trivially empty
		const mineBlocked = blockedTickets(all).map((t) => `${t.id.padEnd(8)} [P${t.priority}][${t.status}] - ${t.title} <- [${t.openDeps.join(', ')}]\n`).join('');
		const theirsBlocked = execFileSync('tk', ['blocked'], { cwd: dir, encoding: 'utf8', env: { ...process.env, TICKETS_DIR: rdir } });
		assert.equal(mineBlocked, theirsBlocked);
		assert.ok(mineBlocked.split('\n').length > 2);
	});

	it('a dep added by addDep is read by tk blocked and tk dep tree', () => {
		const ddir = mkdtempSync(join(tmpdir(), 'tickets-dep-'));
		const put = (id: string, deps: string[] = []) =>
			writeFileSync(join(ddir, `${id}.md`), buildTicket({ id, title: `T ${id}`, status: 'open', deps, tags: [], type: 'task', priority: 2 }));
		put('d-aaaa', ['d-bbbb']);
		put('d-bbbb');
		put('d-cccc');
		const f = join(ddir, 'd-aaaa.md');
		writeFileSync(f, addDep(readFileSync(f, 'utf8'), 'd-cccc'));
		const run = (...args: string[]) => execFileSync('tk', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, TICKETS_DIR: ddir } });
		assert.match(run('blocked'), /^d-aaaa .* <- \[d-bbbb, d-cccc\]$/m);
		assert.match(run('dep', 'tree', 'd-aaaa'), /d-cccc/);
	});
});
