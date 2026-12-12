---
status: in-progress
depends: [18-house-style-alignment]
specs:
  - specs/behaviors/mrkdwn.md
  - specs/commands/write.md
issues: [39, 47]
---

# 19 — escape `&`, `<`, `>` only where Slack decodes them (bot mode)

## Scope

In bot mode, `<`, `>` and `&` inside code reach the reader as visible entities: a list item's inline
code `tool grant <id>` shows as `tool grant &lt;id&gt;` (an ops bot's message), and `&&` in an inline
code span in a paragraph shows as `&amp;&amp;` (#39).

**In:**

- `@jarvus/mack`: tokens carry unescaped text; escaping happens once at emission and only into
  `mrkdwn`; paragraphs/quotes holding inline code render as `rich_text`, code blocks as
  `rich_text_preformatted`; typed `<word>` and backslash escapes kept; autolinks not double-escaped;
  link URL escaping; raw_text table cells written literally.
- slack-axi: Slack tokens in rich_text prose become `user` / `channel` / `broadcast` / `usergroup` /
  `link` elements (#47's list-item case, and the paragraphs that now render as rich_text); the
  `invalid_blocks` fallback converts rich_text to escaped mrkdwn; `--preview` and the draft echo add
  `shows`, each block as the reader will see it.
- The rule table in `specs/behaviors/mrkdwn.md` and a test matrix over context × value.

**Out:** #47's other placements (heading, table cell, link label, list inside a quote): each needs
its own decision about a block type that can carry a mention. Human mode's `<word>` passthrough.

## Implements

- `specs/behaviors/mrkdwn.md` — "Escaping by target", the `invalid_blocks` fallback, `--preview`.
- `specs/commands/write.md` — the bot-mode echo's `shows`.

## Approach

1. Fix the renderer in the fork (JarvusInnovations/mack, PR to `develop`), release it.
2. `src/slack/blocks.ts`: restore protected tokens structurally — split them into elements in rich_text
   prose, verbatim everywhere else; `blocksText` handles rich_text and headers; `blockDisplay` gives
   what a reader sees.
3. `src/commands/write.ts`: `describeOutgoing` adds `shows`.
4. `bun add @jarvus/mack@<released version>` and commit the lockfile.

## Validation

- [x] `test/escaping.test.ts`: exact block JSON for 11 contexts × 6 values (placeholder `<id>`,
      `a && b`, `x > y`, typed `&amp;`, URL with `&`, a mention), a round trip per cell, link URL
      cases, the two reported cases verbatim (generic names), token elements, the fallback text,
      `shows`, and human mode.
- [x] `bun run lint`, `typecheck`, `test` clean against a local build of the fork's PR branch.
- [ ] `@jarvus/mack` released with the fix; dependency bumped; CI green on this PR.
- [ ] Live check (not run): one bot-mode post to a test DM containing the matrix.

## Risks / unknowns

- Code-bearing paragraphs and code blocks change block type (`section` → `rich_text`). A consumer that
  matched on block types sees new ones.
- The `invalid_blocks` fallback writes code unescaped into mrkdwn, as human mode does.

## Notes

## Follow-ups

- **#47 remainder.** A mention in a heading or table cell, a token in a link label, a list inside a
  quote. Tracked as: issue #47.
- **Single-line quote loses its `>`.** The fork prefixes `>` only when a quote's text holds a newline,
  so `> one line` renders as a plain paragraph. Tracked as: None (not filed).
- **Human mode sends a typed `<word>` unescaped.** `slackify-markdown` passes inline HTML through.
  Tracked as: None (not filed).
