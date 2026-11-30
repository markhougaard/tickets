# Tickets

Turn checklist items and notes into tickets with one hotkey, and keep checkboxes in sync
with ticket status. Tickets are plain Markdown files in a folder of your vault, in the
same format as the [`tk`](#working-with-the-tk-command-line-tool) command-line tool, so
you can work with them in Obsidian, in a terminal or with an AI coding agent.

Works on desktop and mobile, and without `tk` installed.

![Three checklist items selected and turned into tickets with one hotkey; ticking a box then closes its ticket](docs/demo.gif)

## What it does

### One hotkey, three cases

Run **Create ticket(s) from selection, line or checklist** from the command palette, or
bind it to a hotkey in *Settings → Hotkeys*. The plugin doesn't set a default hotkey.

| Before | After |
|---|---|
| Words selected inside a line: `please fix the shed light soon` | The words become a link to a new ticket: `please fix the [[tix-a1b2\|shed light]] soon` |
| Cursor on a plain line or bullet: `Call the electrician` | The line becomes a checkbox linked to a new ticket: `- [ ] [[tix-c3d4\|Call the electrician]]` |
| Several checklist items selected | Each unlinked `- [ ] item` becomes `- [ ] [[tix-…\|item]]`, with one ticket per item. Ticked items create closed tickets |

- Deeper-indented lines under an item (that aren't checkboxes) become the ticket's description.
- Headings are skipped, numbered items keep their number, and items that already start with a link are left alone.
- The list's order is *not* treated as work order, so no dependencies are added.

Every new ticket gets a `From [[source note]]` line, so you can get back to where it came from.

### Notes become tickets

Move a note into the tickets folder, or run **Convert this note to a ticket**, and it becomes a ticket:

- **Frontmatter:** it gets ticket frontmatter. `type`, `priority`, `tags`, `parent`, `deps`, `assignee` and `machine` carry over from the note's own frontmatter; other keys are dropped.
- **Title:** the title is the note's first `# heading`, or its file name.
- **ID:** the file is renamed to its new ID, for example `tix-a1b2.md`.
- **Links:** links to the note are rewritten to `[[tix-a1b2|Title]]`, so they still read the same.

Turn on **Settings → Files and links → Automatically update internal links**. In a new vault it is off, and Obsidian then asks "Update links?" on every move, including the rename to the ticket ID. Tickets fixes the links whichever answer is given, but the setting saves answering the question.

### Checkboxes and tickets stay in sync

A checkbox whose text **starts with** a ticket link is tied to that ticket:

- Ticking it closes the ticket, and unticking reopens it.
- When a ticket closes or reopens, including from `tk close` or from editing `status:` by hand, every checkbox tied to it follows.
- When Obsidian starts, the tickets' status wins, so changes made on other devices or in a terminal are picked up.
- Other markers such as `[/]` and `[-]` are left alone.

To re-align everything by hand, run **Sync ticket checkboxes from ticket status**.

### Find tickets by title

Ticket files are named by ID, so each ticket stores its title in `aliases`, and the quick switcher finds it by title. **Add title aliases to every ticket** fills them in for existing tickets.

### What's ready to work on

**Open ready list** (a command, and a ribbon icon) shows in the right sidebar what can be
worked on, in three sections:

- **In progress**: started tickets whose deps are all closed.
- **Ready**: open tickets whose deps are all closed.
- **Blocked**: tickets still waiting on a dep that isn't closed.

The rules and the order (priority, then ID) are those of `tk ready` and `tk blocked`, and the
tests check the lists against `tk`'s own output. A filter box narrows the list by title, ID
or tag, the list updates as tickets change, and a click opens the ticket. It works without
`tk`, on the phone too.

Each ticket gets two lines: the title, and a line with its type, priority and ID (without the
prefix) and its place in the dependency chain:

| Icon | Meaning |
|---|---|
| square, sparkles, bug, mountain, wrench | task, feature, bug, epic, chore |
| green open padlock + N | depends on N tickets, all closed |
| red padlock + N | waiting on N tickets that aren't closed |
| orange key + N | N unfinished tickets wait on this one |

P0 and P1 are highlighted. Colours come from the theme, so they follow light and dark mode.

### Dependencies and starting work

- **Add dependency** opens a search over the open tickets (by title or ID) and makes the
  current ticket wait on the one chosen. The new dep is written inline, the way `tk dep`
  writes it. A ticket can't depend on itself, and a dep that would close a loop is refused,
  with the loop shown.
- **Start ticket** sets the status to `in_progress`, like `tk start`.

Each works on the ticket open in the editor, or, from any other note, on the ticket linked on
the cursor's line, such as a checklist item.

In a ticket's properties, the IDs under `deps` and `links` work as links: a click opens the
ticket, and holding Cmd (Ctrl on Windows and Linux) while hovering shows a preview, which
**Settings → Page preview → Tickets** can change. The file keeps plain IDs, so `tk` reads it
as before.

### A Kanban board with Bases

Obsidian 1.14 and later can show tickets as a Kanban board, with one column per status.
Save this as `Tickets.base`:

```yaml
filters:
  and:
    - file.folder == "Tickets"
views:
  - type: kanban
    name: Board
    groupBy:
      property: status
      direction: DESC
    order:
      - aliases
      - file.name
      - deps
      - tags
```

With `aliases` at the top, the cards show the ticket's title, and `DESC` puts the columns in
the order open, in_progress, closed. Dragging a card to another column changes its status.

Obsidian saves that change by rewriting the whole frontmatter, and turns lists like
`deps: [a, b]` into `- a` blocks that `tk` can't read. Tickets puts them back on one line
straight away, so the board, the Properties panel and other plugins are all safe to use on
tickets.

## Ticket format

```markdown
---
id: tix-a1b2
status: open
deps: []
links: []
created: 2026-11-30T09:00:00Z
type: task
priority: 2
aliases: ["Call the electrician"]
---
# Call the electrician

From [[Plan]]
```

| Field | Meaning |
|---|---|
| `id` | The ticket's ID, and also its file name |
| `status` | `open`, `in_progress` or `closed` |
| `deps` | IDs this ticket waits on |
| `links` | Related IDs |
| `type` | `task`, `bug`, `feature`, `epic` or `chore` |
| `priority` | 0–4, where 0 is highest |

Optional fields: `assignee`, `external-ref`, `parent`, `tags`.

**Lists stay inline** (`deps: [a, b]`). For this reason the plugin edits frontmatter line
by line, through Obsidian's `Vault.process`, instead of using Obsidian's
`processFrontMatter`. That function would rewrite lists as `- a` blocks, which `tk` can't
read. When something else does write block lists into a ticket (the Properties panel, a
Bases board, another plugin), Tickets turns `deps`, `links`, `tags` and `aliases` back into
inline lists. A plugin that keeps turning them back into blocks gets one notice, not a fight.

## Settings

| Setting | Default | |
|---|---|---|
| Tickets folder | `Tickets` | Where ticket notes live |
| ID prefix | `tix` | New IDs look like `tix-a1b2` |
| Assignee | empty | Written to new tickets when set |
| Default type, default priority | `task`, `2` | For new tickets |
| Sync checkboxes with ticket status | on | Turn off to stop ticking from closing tickets, and the reverse |
| Convert notes moved into the tickets folder | on | Turn off to move notes into the folder without converting them |
| Keep title aliases | on | Turn off to stop writing `aliases` |

With the switches off, the plugin only changes files when you run one of its commands.

## Working with the `tk` command-line tool

[`tk`](https://github.com/wedow/ticket) is a small ticket tracker that keeps tickets in a
`.tickets/` folder. This plugin writes the same format, so both can share one folder:

- **Folder:** Obsidian doesn't show folders whose name starts with a dot, so keep the tickets in a visible folder (`Tickets/`) and point `tk` at it:
  ```sh
  cd /path/to/vault && ln -s Tickets .tickets   # or: export TICKETS_DIR=/path/to/vault/Tickets
  ```
- **Synced vaults:** a symlink is itself a dot-file, and sync tools such as Obsidian Sync skip it, so create it on each machine that runs `tk`.
- **ID prefixes:** `tk create` makes IDs from the folder it runs in (a vault folder called `vault` gives `vau-…`), while this plugin uses its own prefix (`tix-…`). Mixed prefixes are harmless, because `tk` reads, matches and links any ID. If you prefer one style, set the plugin's prefix to `tk`'s.
- **`tk close` and `tk reopen`** tick and untick the linked checkboxes the next time Obsidian sees the change.

For working through tickets with Claude Code (`/tickets:next`, `/tickets:plan`,
`/tickets:done`, `/tickets:triage`), see the companion plugin
[markhougaard/tickets-skill](https://github.com/markhougaard/tickets-skill).

## Install

- **Community plugins:** search for *Tickets* in *Settings → Community plugins → Browse*. This applies once the plugin is listed.
- **Beta through BRAT:** install the [BRAT](https://obsidian.md/plugins?id=obsidian42-brat) plugin, then use *Add beta plugin* with `markhougaard/tickets`.
- **Manually:** download `main.js` and `manifest.json` from the [latest release](https://github.com/markhougaard/tickets/releases) into `<vault>/.obsidian/plugins/tickets/`, then enable *Tickets* in *Settings → Community plugins*.

## Development

```sh
npm install
npm run dev     # rebuilds main.js on change; symlink the repo into <vault>/.obsidian/plugins/tickets
npm test        # build, then unit, tk-compatibility and plugin snapshot tests
npm run lint    # includes eslint-plugin-obsidianmd
```

- **Tests:** `tests/plugin.test.ts` runs the built plugin against a small fake Obsidian (`tests/plugin-harness.cjs`) and compares the resulting vault with snapshots in `tests/snapshots/`. The `tk` tests run only when `tk` is installed.
- **Releasing:** run `npm version x.y.z` (it updates `manifest.json` and `versions.json`), then `git push --follow-tags`. The release workflow checks, builds, tests and attests, then creates a draft release.

## License

[MIT](LICENSE)
