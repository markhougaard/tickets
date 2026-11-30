# Contributing

Bug reports, ideas and pull requests are all welcome. Tickets is a small project with one
maintainer, and what follows is how to get a report or a change looked at quickly.

## Issues written as tickets go to the front of the line

Write the issue as a ticket that `tk` can read, and it skips the queue. A report in that
shape goes straight into my own `Tickets/` folder without me retyping it, so it gets picked
up before anything else. Paste it into the issue as a Markdown code block, exactly as `tk`
would write the file:

```markdown
---
id: tix-0000
status: open
deps: []
links: []
created: 2026-12-01T09:00:00Z
type: feature
priority: 3
tags: [reading-view]
---
# Show ticket status next to ticket links in reading view

A checkbox shows whether a linked ticket is closed, but a plain link in a sentence, like
`waiting on [[tix-a1b2|the electrician]]`, gives no hint. A small open/closed marker after
the link would show it without opening the ticket.

## Acceptance Criteria

In reading view, every link to a ticket has a marker for open, in progress or closed, and
the marker updates when the ticket's status changes.
```

The values of `id` and `created` don't matter, I replace them. `type` is `bug`, `feature`,
`task` or `chore`. What does matter is that the file parses: the two `---` lines, lists kept
inline (`tags: [a, b]`), and one `# Title`. The easiest way to get it right is to make the
ticket with `tk create` or with this plugin's hotkey and copy the file.

## Other bug reports

Plain issues are fine too. Include:

- the Obsidian version, desktop or mobile, and the plugin version
- any settings changed from the defaults
- the text of the note before and after, copied as text and not as a screenshot. Most bugs
  depend on the exact line, so an example beats a description.
- whether `tk` touched the files as well

## Working on the code

```sh
npm ci
npm run dev     # rebuilds main.js on every change
```

Symlink the repo into `<vault>/.obsidian/plugins/tickets` in a throwaway vault, never in one
that matters.

### Tickets must stay readable by `tk`

This is the one rule that can't bend. Ticket files have to stay in the format `tk` reads:

- Edit frontmatter line by line. Never use Obsidian's `processFrontMatter`, which turns
  `deps: [a, b]` into a block list that `tk` can't parse.
- Keep lists inline.
- A bare `---` in a ticket body confuses `tk`, so conversion turns it into `***`.

`tests/tk.test.ts` checks this against the real `tk` when it is installed.

### Mobile

The plugin runs on iOS and Android too. No Node or Electron APIs: no `fs`, `path`,
`child_process` or `electron`.

### Tests

`npm test` builds the plugin and runs the unit tests, the `tk` tests and the snapshot tests
against a fake vault. `npm run lint` has to pass as well.

When a change is meant to alter behaviour, regenerate the snapshot it touches (the command is
at the top of `tests/plugin.test.ts`) and say why in the pull request. The
`tk-bridge-settings` snapshot pins the behaviour for people who came from tk-bridge, so a
change there needs a good reason.

## Pull requests

Keep them small, with tests and lint passing. For anything big, open an issue before writing
the code, ideally written as a ticket. Releases are mine: `npm version`, then a draft release
on GitHub.
