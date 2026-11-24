---
name: spalecontest-memory
description: "Search and write this project's SpaleMemory hub - decisions, root causes and conventions kept as linked Markdown notes. Use before answering anything about a past decision, and after learning something durable."
---

# SpaleMemory

SpaleMemory keeps a project's memory hub: plain Markdown notes linked by
`[[title]]`, managed by SpaleStudio. Reach it through the `spalecontest-memory` MCP
server. Do not write into `.spalecontestmemory` with file tools - the server is what
keeps the front matter, the file names and the links correct.

## When the hub is missing

You do not need to set anything up. In a project without a hub, the first
memory tool call creates it in the MCP server's current project folder, so search
as you start a task and write as you work. Existing notes are preserved; no other
path is accepted and folder trust is never granted. `memory_init` with `{}` does
the same on its own. If a tool says the folder is untrusted, the user must open
and trust that project in SpaleStudio first. If a missing hub is still reported
instead of created, restart the agent/MCP connection with the updated SpaleStudio
executable; an already running server may still behave the older way.

## The three areas

A hub has three standing areas, and they are not the same kind of thing:

- **Wiki** is the reference shelf: entries written to be read again. It is the
  half to trust when two notes disagree.
- **Raw** is what was dropped in unsorted - a thought typed in a hurry, a pasted
  page, a captured line. SpaleStudio distils Raw into Wiki over time.
- **Output** is what agents wrote. A new `memory_write` note is filed here.

So: search Wiki first for reference, write your results to Output, and never
write into Wiki yourself - the distiller owns that shelf. A note somebody has
already filed stays where they put it, however many times you append to it.

## When to search

Before answering a question about a past decision, a root cause, a convention,
or why something is the way it is: call `memory_search` first. One call, a few
words. Every hit says which `area` it came off, so prefer the ones whose area
is `Wiki` and treat a `Raw` hit as something nobody has checked yet. Read the
promising hit with `memory_read`, which also gives you the notes that link to
it.

## When to write

Call `memory_write` - which files into Output - when you learn something that
will still be true in three weeks and is not obvious from reading the code:

- a decision, and the reason behind it
- a root cause somebody spent an afternoon finding
- a convention this codebase follows that is not written down
- a measurement, with the number

Not: what you did this session, a summary of the conversation, a restatement of
the code, or anything you have not verified.

## Note conventions

- The title is the identity. Links resolve on it, so link to the exact title
  `memory_write` gives back, not the one you typed.
- To change a title, call `memory_rename`. It rewrites every `[[link]]` that
  pointed at the old one. Renaming the file yourself, or editing `title:` with a
  file tool, leaves every inbound link dangling.
- One claim per note. A short specific title beats a long vague one.
- Link rather than repeat: `links: ["Trust model"]`, or `memory_link` afterwards.
- Append is the default. Replace only what you wrote and know is wrong.
- Add to the day's note with `memory_daily` when something is worth a line but
  not a note of its own.

## Tools

`memory_init()` - create or activate this trusted project's hub; no arguments.
`memory_search(query, hub?, limit?)` - ranked, titles plus one matching line.
`memory_read(title|path, hub?)` - body, front matter, links, backlinks.
`memory_write(title, body, links?, tags?, mode?)` - create or update.
`memory_link(from, to)` - add a link without rewriting a body.
`memory_rename(from, to)` - change a title, taking every inbound link with it.
`memory_recent(n?)` - what changed lately.
`memory_daily(date?, append?)` - today's note.
