// Checks that the tk command-line tool reads what buildTicket writes, and that setField/getField
// read what tk writes. Skipped when tk isn't on PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildTicket, getField, setField } from '../src/format.ts';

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
});
