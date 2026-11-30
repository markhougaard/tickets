// Runs a built main.js against a fake Obsidian (vault, metadata cache, editor) through a
// fixed script of user actions, and prints the resulting files and notices as JSON.
// Usage: SETTINGS='{"prefix":"mar"}' [NO_LINK_UPDATE=1] node tests/plugin-harness.cjs main.js
// Deterministic: Math.random and Date are stubbed. Used by tests/plugin.test.ts.
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');

class TAbstractFile { constructor(p) { this.setPath(p); } setPath(p) { this.path = p; this.name = p.split('/').pop(); } get parent() { const i = this.path.lastIndexOf('/'); return { path: i < 0 ? '/' : this.path.slice(0, i) }; } }
class TFile extends TAbstractFile { get extension() { return this.name.split('.').pop(); } get basename() { return this.name.replace(/\.[^.]+$/, ''); } }
class TFolder extends TAbstractFile {}
const notices = [];
class Notice { constructor(m) { notices.push(m); } }
class Plugin { constructor(app) { this.app = app; this.commands = {}; } async loadData() { return process.env.SETTINGS ? JSON.parse(process.env.SETTINGS) : null; } async saveData() {} addCommand(c) { this.commands[c.id] = c; } addSettingTab() {} registerEvent() {} register() {} registerView() {} addRibbonIcon() { return {}; } registerHoverLinkSource() {} registerDomEvent() {} }
class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
class Setting {}
function parseYaml(s) { const o = {}; for (const l of s.split('\n')) { const m = l.match(/^(\w[\w-]*):\s*(.*)$/); if (!m) continue; let v = m[2]; if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean); else if (/^\d+$/.test(v)) v = Number(v); o[m[1]] = v; } return o; }
function normalizePath(p) { p = p.replace(/[\\/\u00A0\u202F]+/g, '/').replace(/^\/+|\/+$/g, ''); return p === '' ? '/' : p.normalize('NFC'); }
const stub = { normalizePath, Plugin, Notice, PluginSettingTab, Setting, parseYaml, TFile, TFolder, TAbstractFile, MarkdownView: class {}, ItemView: class {}, FuzzySuggestModal: class {}, Keymap: { isModEvent: () => false } };
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === 'obsidian' ? stub : origLoad.call(this, req, ...rest); };

// deterministic ids and time
let seed = 1; Math.random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const RealDate = Date; global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['2026-11-30T12:00:00.000Z'])); } };

// ---- fake vault ----
const files = new Map(); // path -> {file, text}
const folders = new Set(['']);
const handlers = { rename: [], changed: [], delete: [] };
const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
function resolve(lp, src) { const c = [lp, lp + '.md']; for (const [p, e] of files) if (c.includes(p) || c.includes(e.file.name) || e.file.basename === lp) return e.file; return null; }
function resolvedLinks() { const out = {}; for (const [p, e] of files) { const t = {}; for (const m of e.text.matchAll(linkRe)) { const d = resolve(m[1], p); if (d) t[d.path] = (t[d.path] || 0) + 1; } out[p] = t; } return out; }
const app = {
  vault: {
    getAbstractFileByPath: (p) => files.get(p)?.file || (folders.has(p) ? new TFolder(p) : null),
    createFolder: async (p) => { folders.add(p); },
    create: async (p, t) => { const f = new TFile(p); files.set(p, { file: f, text: t }); return f; },
    read: async (f) => files.get(f.path).text,
    cachedRead: async (f) => files.get(f.path).text,
    modify: async (f, t) => { files.get(f.path).text = t; },
    process: async (f, fn) => { const e = files.get(f.path); e.text = fn(e.text); return e.text; },
    getMarkdownFiles: () => [...files.values()].map((e) => e.file).filter((f) => f.extension === 'md'),
    on: (ev, h) => { handlers[ev].push(h); return {}; },
  },
  metadataCache: {
    getFirstLinkpathDest: (lp, src) => resolve(lp, src),
    fileToLinktext: (f) => f.basename,
    get resolvedLinks() { return resolvedLinks(); },
    on: (ev, h) => { handlers[ev].push(h); return {}; },
  },
  fileManager: {
    // NO_LINK_UPDATE=1 acts like Obsidian with "Automatically update internal links" off (a new vault's default).
    renameFile: async (f, np) => { const e = files.get(f.path); const old = f.path; files.delete(old); f.setPath(np); files.set(np, e);
      if (!process.env.NO_LINK_UPDATE) for (const [p, o] of files) o.text = o.text.replace(/\[\[([^\]|#]+)((?:#[^\]|]*)?)(\|[^\]]*)?\]\]/g, (m, lp, sub, al) => ([old, old.replace(/\.md$/, ''), old.split('/').pop().replace(/\.md$/, '')].includes(lp) ? `[[${f.basename}${sub}${al || ''}]]` : m));
      for (const h of handlers.rename) h(f, old); },
  },
  workspace: { onLayoutReady: (fn) => fn(), getActiveFile: () => null, getLeavesOfType: () => [], on: () => ({}) },
};
global.window = { setTimeout: () => 0, clearTimeout: () => {} };
global.document = {};
const put = (p, t) => { files.set(p, { file: new TFile(p), text: t }); };

class Editor { constructor(f, lines, from, to) { this.f = f; this.lines = lines; this.from = from; this.to = to || from; }
  getCursor(w) { return w === 'to' ? this.to : this.from; } getLine(i) { return this.lines[i]; } lineCount() { return this.lines.length; }
  setLine(i, t) { this.lines[i] = t; } getSelection() { if (this.from.line !== this.to.line) return ''; return this.lines[this.from.line].slice(this.from.ch, this.to.ch); }
  replaceSelection(t) { const l = this.lines[this.from.line]; this.lines[this.from.line] = l.slice(0, this.from.ch) + t + l.slice(this.to.ch); } }

(async () => {
  // main.js is CommonJS (as Obsidian loads it); copy to .cjs so Node doesn't treat it as ESM.
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tickets-')), 'main.cjs');
  fs.copyFileSync(path.resolve(process.argv[2]), tmp);
  const mod = require(tmp);
  const P = mod.default || mod;
  const plugin = new P(app, {});
  await plugin.onload();
  const fire = async (file) => { for (const h of handlers.changed) h(file, files.get(file.path).text); await plugin.queue; };
  const flush = () => plugin.queue;

  // 1. checklist selection: 3 items, one checked, one with description, one already linked
  put('Plan.md', '');
  let ed = new Editor(files.get('Plan.md').file, ['# Plan', '- [ ] Buy cables', '  bring the long ones', '  - [ ] nested', '- [x] Done already', '- [ ] [[x|linked]]'], { line: 1, ch: 0 }, { line: 5, ch: 3 });
  (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(ed, { file: files.get('Plan.md').file }); await flush();
  files.get('Plan.md').text = ed.lines.join('\n');
  // 2. plain line, 3. words in a line, 4. heading refused, 5. numbered plain list item
  ed = new Editor(files.get('Plan.md').file, ['Call the electrician tomorrow', 'please fix the [[Old|shed]] light | soon', '## Heading', '3. Order disks'], { line: 0, ch: 4 });
  (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(ed, { file: files.get('Plan.md').file }); await flush();
  ed.from = ed.to = undefined; ed.from = { line: 1, ch: 15 }; ed.to = { line: 1, ch: 40 };
  (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(ed, { file: files.get('Plan.md').file }); await flush();
  ed.from = ed.to = { line: 2, ch: 0 };
  (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(ed, { file: files.get('Plan.md').file }); await flush();
  ed.from = ed.to = { line: 3, ch: 0 };
  (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(ed, { file: files.get('Plan.md').file }); await flush();
  put('Plan2.md', ed.lines.join('\n'));

  // 6. convert a note moved into Tickets/ (frontmatter kept, H1 title, links rewritten, --- in body)
  put('Index.md', '- [ ] [[Fix the gate]]\nsee [[Fix the gate#Steps]] and ![[Fix the gate]]');
  put('Fix the gate.md', '---\ntype: bug\npriority: 1\ntags: [garden, gate]\ndeps: [mar-zzzz]\nmachine: pi4\nfoo: bar\n---\n# Fix the gate\n\nIt sticks.\n\n---\n\n## Steps\n- oil');
  await app.fileManager.renameFile(files.get('Fix the gate.md').file, 'Tickets/Fix the gate.md'); await flush();

  // 7. tick a box in a note -> ticket closes; 8. ticket reopened -> box unticks; 9. reconcile
  const planText = files.get('Plan.md').text; await fire(files.get('Plan.md').file); // first sighting
  files.get('Plan.md').text = planText.replace('- [ ] [[', '- [x] [['); await fire(files.get('Plan.md').file);
  const afterTick = [...files].filter(([, e]) => e.text.includes('# Buy cables')).map(([, e]) => e.text.match(/status: .*/)[0]).join();
  const closedTicket = [...files.keys()].find((p) => p.startsWith('Tickets/') && files.get(p).text.includes('Buy cables'));
  files.get(closedTicket).text = files.get(closedTicket).text.replace('status: closed', 'status: open').replace('# Buy cables', '# Buy long cables');
  await fire(files.get(closedTicket).file);
  await plugin.reconcileAll(true); await plugin.backfillAliases();

  // 10. quotes and callouts (kept last so the IDs above don't change): checklist selection in a
  // callout with a description and a nested quote, a plain callout line, the callout title
  // refused, then tick -> ticket closes and ticket reopened -> box unticks.
  const create = (e, f) => (plugin.commands['create-tickets-from-checklist'] || plugin.commands['create-from-selection']).editorCallback(e, { file: f });
  put('Callout.md', '');
  const cf = files.get('Callout.md').file;
  ed = new Editor(cf, ['> [!todo] Weekend', '> - [ ] Order paint', '>   two coats', '> > - [x] Nested quote item', '> Call the plumber'], { line: 0, ch: 0 }, { line: 3, ch: 5 });
  create(ed, cf); await flush();
  ed.from = ed.to = { line: 4, ch: 4 }; create(ed, cf); await flush();
  ed.from = ed.to = { line: 0, ch: 4 }; create(ed, cf); await flush();
  files.get('Callout.md').text = ed.lines.join('\n'); await fire(cf); // first sighting
  files.get('Callout.md').text = files.get('Callout.md').text.replace('> - [ ] [[', '> - [x] [['); await fire(cf);
  const paint = [...files.keys()].find((p) => p.startsWith('Tickets/') && files.get(p).text.includes('# Order paint'));
  const calloutAfterTick = files.get(paint).text.match(/status: .*/)[0];
  files.get(paint).text = files.get(paint).text.replace('status: closed', 'status: open'); await fire(files.get(paint).file);

  // 11. Obsidian's frontmatter writer (a Bases Kanban drag, the Properties panel) rewrites lists
  // as block lists: fixed. A plugin that only re-blocks them: left alone, one notice. A second
  // real edit: fixed again.
  const blockify = (t) => t.replace(/^(deps|links|tags|aliases): \[(.*)\]$/gm, (m, k, v) => {
    const items = k === 'aliases' ? JSON.parse(`[${v}]`) : v.split(',').map((x) => x.trim()).filter(Boolean);
    return items.length ? `${k}:\n${items.map((x) => `  - ${/[:#]/.test(x) ? JSON.stringify(x) : x}`).join('\n')}` : m;
  });
  put('Tickets/tix-blk1.md', '---\nid: tix-blk1\nstatus: open\ndeps: [tix-blk2]\nlinks: []\ncreated: 2026-11-30T12:00:00Z\ntype: task\npriority: 2\ntags: [garden, gate]\naliases: ["Fix: the gate"]\n---\n# Fix: the gate\n');
  const blk = files.get('Tickets/tix-blk1.md');
  blk.text = blockify(blk.text).replace('status: open', 'status: in_progress'); await fire(blk.file);
  const afterDrag = blk.text;
  blk.text = blockify(blk.text); await fire(blk.file);
  const afterReblock = blk.text;
  blk.text = blockify(blk.text).replace('status: in_progress', 'status: closed'); await fire(blk.file);
  const blockLists = { afterDrag, afterReblock, afterSecondDrag: blk.text };

  // 12. Add dependency and Start ticket, through the plugin's own methods (the picker is UI).
  put('Tickets/tix-dep1.md', '---\nid: tix-dep1\nstatus: open\ndeps: []\nlinks: []\ncreated: 2026-11-30T12:00:00Z\ntype: task\npriority: 2\naliases: ["First"]\n---\n# First\n');
  put('Tickets/tix-dep2.md', '---\nid: tix-dep2\nstatus: open\ndeps: []\nlinks: []\ncreated: 2026-11-30T12:00:00Z\ntype: task\npriority: 2\naliases: ["Second"]\n---\n# Second\n');
  const d1 = files.get('Tickets/tix-dep1.md'), d2 = files.get('Tickets/tix-dep2.md');
  const depScene = {
    added: await plugin.addDependency(d1.file, 'tix-dep2'),
    again: await plugin.addDependency(d1.file, 'tix-dep2'),
    self: await plugin.addDependency(d1.file, 'tix-dep1'),
    loop: await plugin.addDependency(d2.file, 'tix-dep1'),
  };
  await plugin.startTicket(d2.file);
  depScene.first = d1.text; depScene.second = d2.text;

  const out = {}; for (const [p, e] of [...files].sort()) out[p] = e.text;
  console.log(JSON.stringify({ afterTick, calloutAfterTick, blockLists, depScene, files: out, notices: notices.map((n) => n.replace(/^(tk bridge|Tickets): /, 'PREFIX: ')) }, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
