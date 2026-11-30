/*
 * tk bridge — glue between Obsidian notes and `tk` tickets in Tickets/.
 *
 * - Command "Create ticket(s) from selection, line or checklist" (Cmd+Shift+T):
 *   words selected inside a line become [[<id>|words]] in place; a plain line
 *   under the cursor becomes `- [ ] [[<id>|line]]`; otherwise each selected
 *   `- [ ] text` becomes `- [ ] [[<id>|text]]`. Indented non-checkbox lines
 *   under an item become the ticket description.
 * - Moving a note into Tickets/ (or command "Convert note to ticket") turns it
 *   into a ticket: tk frontmatter, `# Title`, renamed to <id>.md, and links to
 *   it rewritten as [[<id>|Title]].
 * - Two-way sync: ticking a checkbox that starts with a ticket link closes the
 *   ticket, unticking reopens it; a ticket whose status changes (e.g. via
 *   `tk close`) ticks/unticks every such checkbox.
 * - Every ticket carries `aliases: ["<title>"]` so the quick switcher finds it.
 *
 * Ticket files are written in exactly the line format `tk` produces. Never use
 * processFrontMatter on them: it re-serializes `deps: [a, b]` as a block list,
 * which tk's parser can't read.
 *
 * Plain JS, no Node APIs, so it runs on mobile too.
 */
const { Plugin, Notice, PluginSettingTab, Setting, parseYaml } = require("obsidian");

const DEFAULTS = { folder: "Tickets", prefix: "mar", assignee: "Mark Hougaard", type: "task", priority: 2 };
const TYPES = ["bug", "feature", "task", "epic", "chore"];
const STATUSES = ["open", "in_progress", "closed"];
// `- [x] [[target#sub|alias]] ...` — the checkbox text must START with the link.
const CHECKBOX_LINK = /^(\s*(?:[-*+]|\d+[.)]) \[)(.)(\] +)\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/;
const CHECKBOX = /^(\s*)([-*+]|\d+[.)]) \[(.)\] +(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])[ \t]+(.*)$/;

// A line's text without its indent, list marker and checkbox.
function lineContent(line) {
  return line.replace(/^\s*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\[.\][ \t]+)?/, "");
}

// ---------- text helpers (line-based, to match tk's own parser) ----------

function splitFm(text) {
  const lines = text.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  return { lines, end }; // frontmatter = lines[1..end-1]
}

function getField(text, key) {
  const fm = splitFm(text);
  if (!fm) return null;
  for (let i = 1; i < fm.end; i++) {
    const m = fm.lines[i].match(new RegExp(`^${key}:\\s*(.*)$`));
    if (m) return m[1].trim();
  }
  return null;
}

function setField(text, key, value) {
  const fm = splitFm(text);
  if (!fm) return text;
  const line = `${key}: ${value}`;
  for (let i = 1; i < fm.end; i++) {
    if (new RegExp(`^${key}:`).test(fm.lines[i])) {
      if (fm.lines[i] === line) return text;
      fm.lines[i] = line;
      return fm.lines.join("\n");
    }
  }
  fm.lines.splice(fm.end, 0, line);
  return fm.lines.join("\n");
}

function titleOf(text) {
  const fm = splitFm(text);
  const body = fm ? fm.lines.slice(fm.end + 1) : text.split("\n");
  for (const l of body) {
    const m = l.match(/^# (.+)$/);
    if (m) return m[1].trim();
  }
  return null;
}

// Safe as link display text and as a title.
function cleanTitle(s) {
  return s
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "$1")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\|/g, "/")
    .replace(/[\[\]]/g, "")
    .trim();
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function flowList(v) {
  if (v == null || v === "") return [];
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  return String(v).replace(/[\[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean);
}

function buildTicket(t) {
  const out = ["---", `id: ${t.id}`, `status: ${t.status}`, `deps: [${t.deps.join(", ")}]`,
    `links: []`, `created: ${nowIso()}`, `type: ${t.type}`, `priority: ${t.priority}`];
  if (t.assignee) out.push(`assignee: ${t.assignee}`);
  if (t.externalRef) out.push(`external-ref: ${t.externalRef}`);
  if (t.parent) out.push(`parent: ${t.parent}`);
  if (t.tags.length) out.push(`tags: [${t.tags.join(", ")}]`);
  if (t.machine) out.push(`machine: ${t.machine}`);
  out.push(`aliases: ${JSON.stringify([t.title])}`, "---", `# ${t.title}`, "");
  // tk toggles frontmatter on every bare `---` line, so never leave one in a body.
  const body = (t.body || "").replace(/^---[ \t]*$/gm, "***").trim();
  if (body) out.push(body, "");
  return out.join("\n");
}

// ---------- plugin ----------

module.exports = class TkBridge extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.boxState = new Map(); // notePath -> Map(ticketPath -> checked)
    this.busy = new Set();     // paths being converted
    this.queue = Promise.resolve();

    this.addSettingTab(new TkBridgeSettings(this.app, this));

    this.addCommand({
      id: "create-tickets-from-checklist",
      icon: "square-check-big",
      name: "Create ticket(s) from selection, line or checklist",
      editorCallback: (editor, view) => this.enqueue(() => this.createFromChecklist(editor, view.file)),
    });
    this.addCommand({
      id: "convert-note-to-ticket",
      icon: "ticket",
      name: "Convert this note to a ticket",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f || f.extension !== "md") return false;
        if (!checking) this.enqueue(() => this.convert(f));
        return true;
      },
    });
    this.addCommand({
      id: "sync-checkboxes",
      icon: "refresh-cw",
      name: "Sync ticket checkboxes from ticket status",
      callback: () => this.enqueue(() => this.reconcileAll(true)),
    });
    this.addCommand({
      id: "backfill-aliases",
      icon: "tags",
      name: "Add title aliases to all tickets",
      callback: () => this.enqueue(() => this.backfillAliases()),
    });

    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
        const oldDir = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
        if (this.inFolder(file) && oldDir !== this.settings.folder && !this.busy.has(file.path)) {
          this.enqueue(() => this.convert(file, true));
        } else if (this.boxState.has(oldPath)) {
          this.boxState.set(file.path, this.boxState.get(oldPath));
          this.boxState.delete(oldPath);
        }
      }));
      this.registerEvent(this.app.metadataCache.on("changed", (file, data) => {
        if (file.extension !== "md" || this.busy.has(file.path)) return;
        this.enqueue(() => (this.inFolder(file) ? this.onTicketChanged(file, data) : this.onNoteChanged(file, data)));
      }));
      // Let the link index settle, then align checkboxes with ticket status.
      window.setTimeout(() => this.enqueue(() => this.reconcileAll(false)), 3000);
    });
  }

  enqueue(fn) {
    this.queue = this.queue.then(fn).catch((e) => {
      console.error("[tk-bridge]", e);
      new Notice(`tk bridge: ${e.message || e}`);
    });
    return this.queue;
  }

  inFolder(file) {
    return file && file.extension === "md" && file.parent && file.parent.path === this.settings.folder;
  }

  resolveTicket(linkpath, sourcePath) {
    const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
    return this.inFolder(dest) ? dest : null;
  }

  newId() {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (;;) {
      let h = "";
      for (let i = 0; i < 4; i++) h += chars[Math.floor(Math.random() * chars.length)];
      const id = `${this.settings.prefix}-${h}`;
      if (!this.app.vault.getAbstractFileByPath(`${this.settings.folder}/${id}.md`)) return id;
    }
  }

  // Map(ticketPath -> checked) for checkbox lines in a note that start with a ticket link.
  scanNote(text, notePath) {
    const res = new Map();
    for (const line of text.split("\n")) {
      const m = line.match(CHECKBOX_LINK);
      if (!m) continue;
      const t = this.resolveTicket(m[4], notePath);
      if (t && !res.has(t.path)) res.set(t.path, m[2] === "x" || m[2] === "X");
    }
    return res;
  }

  // ---------- checklist -> tickets ----------

  // Deeper-indented, non-checkbox lines directly below line i are its description.
  descriptionBelow(editor, i, indentLen) {
    const desc = [];
    for (let j = i + 1; j < editor.lineCount(); j++) {
      const l = editor.getLine(j);
      if (!l.trim() || l.match(/^\s*/)[0].length <= indentLen || CHECKBOX.test(l)) break;
      desc.push(l);
    }
    if (!desc.length) return "";
    const minInd = Math.min(...desc.map((l) => l.match(/^\s*/)[0].length));
    return desc.map((l) => l.slice(minInd)).join("\n");
  }

  async newTicket(file, title, checked, descText) {
    const folder = this.settings.folder;
    if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    const id = this.newId();
    const path = `${folder}/${id}.md`;
    const srcLink = `[[${this.app.metadataCache.fileToLinktext(file, path)}]]`;
    await this.app.vault.create(path, buildTicket({
      id, title, status: checked ? "closed" : "open", deps: [], tags: [],
      type: this.settings.type, priority: this.settings.priority, assignee: this.settings.assignee,
      body: `From ${srcLink}${descText ? "\n\n" + descText : ""}`,
    }));
    return { id, path };
  }

  recordBox(notePath, ticketPath, checked) {
    if (!this.boxState.has(notePath)) this.boxState.set(notePath, new Map());
    this.boxState.get(notePath).set(ticketPath, checked);
  }

  // One hotkey, three cases:
  //  1. words selected inside a line -> replaced in place by [[id|words]] (no checkbox)
  //  2. cursor on (or whole selection of) one plain line -> line becomes - [ ] [[id|line]]
  //  3. otherwise -> every unlinked checkbox line in the selection becomes a ticket
  async createFromChecklist(editor, file) {
    const fromC = editor.getCursor("from");
    const toC = editor.getCursor("to");

    if (fromC.line === toC.line) {
      const i = fromC.line;
      const line = editor.getLine(i);
      const sel = editor.getSelection();

      const selText = lineContent(sel.trim()).trim();
      if (selText && selText !== lineContent(line).trim()) {
        const title = cleanTitle(selText);
        if (!title) return void new Notice("Nothing to turn into a ticket in the selection");
        const { id } = await this.newTicket(file, title, false, "");
        const lead = sel.match(/^\s*/)[0];
        const trail = sel.match(/\s*$/)[0];
        editor.replaceSelection(`${lead}[[${id}|${title}]]${trail}`);
        return void new Notice(`Created ticket ${id}`);
      }

      if (!CHECKBOX.test(line)) {
        const trimmed = line.trim();
        if (!trimmed) return void new Notice("Nothing to turn into a ticket on this line");
        if (/^#{1,6}\s/.test(trimmed)) return void new Notice("Headings aren't turned into tickets");
        const m = line.match(LIST_ITEM);
        const indent = line.match(/^\s*/)[0];
        const bullet = m ? m[2] : "-";
        const text = m ? m[3] : trimmed;
        if (text.startsWith("[[")) return void new Notice("This line already starts with a link");
        const title = cleanTitle(text);
        if (!title) return void new Notice("Nothing to turn into a ticket on this line");
        const { id, path } = await this.newTicket(file, title, false, this.descriptionBelow(editor, i, indent.length));
        editor.setLine(i, `${indent}${bullet} [ ] [[${id}|${title}]]`);
        this.recordBox(file.path, path, false);
        return void new Notice(`Created ticket ${id}`);
      }
    }

    let n = 0;
    for (let i = fromC.line; i <= toC.line; i++) {
      const m = editor.getLine(i).match(CHECKBOX);
      if (!m || m[4].startsWith("[[")) continue;
      const [, indent, bullet, mark, text] = m;
      const title = cleanTitle(text);
      if (!title) continue;
      const checked = mark === "x" || mark === "X";
      const { id, path } = await this.newTicket(file, title, checked, this.descriptionBelow(editor, i, indent.length));
      editor.setLine(i, `${indent}${bullet} [${mark}] [[${id}|${title}]]`);
      this.recordBox(file.path, path, checked);
      n++;
    }
    new Notice(n ? `Created ${n} ticket${n > 1 ? "s" : ""}` : "No unlinked checklist items in the selection");
  }

  // ---------- note -> ticket ----------

  async convert(file, viaMove = false) {
    const vault = this.app.vault;
    const text = await vault.read(file);
    if (getField(text, "id")) {
      if (!viaMove) new Notice("Already a ticket");
      return;
    }
    let fm = {};
    let body = text;
    const split = splitFm(text);
    if (split) {
      try { fm = parseYaml(split.lines.slice(1, split.end).join("\n")) || {}; } catch (e) { fm = {}; }
      body = split.lines.slice(split.end + 1).join("\n");
    }
    let title = file.basename;
    const h1 = body.match(/^# (.+)$/m);
    if (h1) {
      title = h1[1];
      body = body.replace(/^# .+\n?/m, "");
    }
    title = cleanTitle(title);

    const prio = Number.isInteger(Number(fm.priority)) && fm.priority >= 0 && fm.priority <= 4 ? Number(fm.priority) : this.settings.priority;
    const id = this.newId();
    const target = `${this.settings.folder}/${id}.md`;
    const oldPath = file.path;
    const sources = Object.entries(this.app.metadataCache.resolvedLinks)
      .filter(([src, targets]) => targets[oldPath] && src !== oldPath)
      .map(([src]) => src);

    this.busy.add(oldPath);
    this.busy.add(target);
    try {
      await vault.modify(file, buildTicket({
        id, title, body,
        status: STATUSES.includes(fm.status) ? fm.status : "open",
        type: TYPES.includes(fm.type) ? fm.type : this.settings.type,
        priority: prio,
        assignee: fm.assignee || this.settings.assignee,
        externalRef: fm["external-ref"] || "",
        parent: fm.parent || "",
        tags: flowList(fm.tags),
        deps: flowList(fm.deps),
        machine: fm.machine || "",
      }));
      if (!this.app.vault.getAbstractFileByPath(this.settings.folder)) await vault.createFolder(this.settings.folder);
      await this.app.fileManager.renameFile(file, target); // updates links (alwaysUpdateLinks)
    } finally {
      this.busy.delete(oldPath);
      this.busy.delete(target);
    }

    // Obsidian rewrote links to [[<id>]]; give them the title as display text.
    for (const src of sources) {
      const sf = vault.getAbstractFileByPath(src);
      if (!sf) continue;
      await vault.process(sf, (t) => {
        const out = t.replace(/(^|[^!])\[\[([^\]|#]+)(#[^\]|]*)?\]\]/g, (m, pre, lp, sub) =>
          this.resolveTicket(lp, src) === file ? `${pre}[[${lp}${sub || ""}|${title}]]` : m);
        this.boxState.set(src, this.scanNote(out, src));
        return out;
      });
    }
    new Notice(`Ticket ${id}: ${title}`);
  }

  // ---------- sync ----------

  async onNoteChanged(file, text) {
    const cur = this.scanNote(text, file.path);
    const prev = this.boxState.get(file.path);
    if (!cur.size && !prev) return;
    this.boxState.set(file.path, cur);
    if (!prev) return; // first sighting: record only, act on later changes
    for (const [tp, checked] of cur) {
      if (!prev.has(tp) || prev.get(tp) === checked) continue;
      const tf = this.app.vault.getAbstractFileByPath(tp);
      if (!tf) continue;
      await this.app.vault.process(tf, (t) => {
        const status = getField(t, "status");
        if (checked && status !== "closed") return setField(t, "status", "closed");
        if (!checked && status === "closed") return setField(t, "status", "open");
        return t;
      });
    }
  }

  async onTicketChanged(file, text) {
    if (!getField(text, "id")) return;
    await this.ensureAlias(file, text);
    await this.pushStatus(file, getField(text, "status") === "closed");
  }

  // Set every `- [?] [[ticket...]]` box in linking notes to match the ticket.
  async pushStatus(ticket, closed) {
    for (const [src, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
      if (!targets[ticket.path]) continue;
      const sf = this.app.vault.getAbstractFileByPath(src);
      if (!sf || this.inFolder(sf)) continue;
      const text = await this.app.vault.read(sf);
      const out = this.applyBoxes(text, src, (tp) => (tp === ticket.path ? closed : null));
      if (out !== text) {
        await this.app.vault.process(sf, (t) => this.applyBoxes(t, src, (tp) => (tp === ticket.path ? closed : null)));
      }
      const state = this.boxState.get(src) || new Map();
      if (state.has(ticket.path) || out !== text) state.set(ticket.path, closed);
      this.boxState.set(src, this.scanNote(out, src));
    }
  }

  // want(ticketPath) -> true (tick) | false (untick) | null (leave). Only flips x <-> space,
  // so other markers like [/] or [-] are left alone while the ticket is open.
  applyBoxes(text, src, want) {
    return text.split("\n").map((line) => {
      const m = line.match(CHECKBOX_LINK);
      if (!m) return line;
      const t = this.resolveTicket(m[4], src);
      const w = t ? want(t.path) : null;
      if (w === null) return line;
      const isX = m[2] === "x" || m[2] === "X";
      if (w && !isX) return m[1] + "x" + line.slice(m[1].length + 1);
      if (!w && isX) return m[1] + " " + line.slice(m[1].length + 1);
      return line;
    }).join("\n");
  }

  // Ticket status wins: used at startup, when edits may have happened elsewhere.
  async reconcileAll(verbose) {
    const status = new Map();
    let changed = 0;
    for (const [src, targets] of Object.entries(this.app.metadataCache.resolvedLinks)) {
      const ticketPaths = Object.keys(targets).filter((p) => p.startsWith(this.settings.folder + "/"));
      const sf = this.app.vault.getAbstractFileByPath(src);
      if (!ticketPaths.length || !sf || this.inFolder(sf)) continue;
      for (const tp of ticketPaths) {
        if (status.has(tp)) continue;
        const tf = this.app.vault.getAbstractFileByPath(tp);
        status.set(tp, tf ? getField(await this.app.vault.cachedRead(tf), "status") === "closed" : null);
      }
      const want = (tp) => (status.has(tp) ? status.get(tp) : null);
      const text = await this.app.vault.read(sf);
      const out = this.applyBoxes(text, src, want);
      this.boxState.set(src, this.scanNote(out, src));
      if (out !== text) {
        await this.app.vault.process(sf, (t) => this.applyBoxes(t, src, want));
        changed++;
      }
    }
    if (verbose) new Notice(`tk bridge: ${changed} note${changed === 1 ? "" : "s"} updated`);
  }

  async ensureAlias(file, text) {
    const title = titleOf(text);
    if (!title) return false;
    const want = JSON.stringify([title]);
    const cur = getField(text, "aliases");
    if (cur === want) return false;
    if (cur === "") return false; // block-style list written by hand: leave it
    await this.app.vault.process(file, (t) => setField(t, "aliases", want));
    return true;
  }

  async backfillAliases() {
    let n = 0;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!this.inFolder(f)) continue;
      const text = await this.app.vault.read(f);
      if (getField(text, "id") && (await this.ensureAlias(f, text))) n++;
    }
    new Notice(`tk bridge: aliases added/updated on ${n} ticket${n === 1 ? "" : "s"}`);
  }
};

class TkBridgeSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    const save = () => this.plugin.saveData(s);
    const text = (name, desc, key) =>
      new Setting(containerEl).setName(name).setDesc(desc)
        .addText((t) => t.setValue(String(s[key])).onChange((v) => { s[key] = v.trim(); save(); }));
    text("Tickets folder", "Folder tk reads (via the .tickets symlink).", "folder");
    text("ID prefix", "New IDs look like <prefix>-a1b2.", "prefix");
    text("Assignee", "Written to new tickets, like tk's git user.name default.", "assignee");
    new Setting(containerEl).setName("Default type")
      .addDropdown((d) => { TYPES.forEach((t) => d.addOption(t, t)); d.setValue(s.type).onChange((v) => { s.type = v; save(); }); });
    new Setting(containerEl).setName("Default priority").setDesc("0 = highest")
      .addDropdown((d) => { [0, 1, 2, 3, 4].forEach((p) => d.addOption(String(p), String(p))); d.setValue(String(s.priority)).onChange((v) => { s.priority = Number(v); save(); }); });
  }
}
