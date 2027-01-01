# @talkandcomment/cli

Read a [Talk & Comment](https://talkandcomment.com) voice note from your terminal, or let your coding
agent read it. With Talk & Comment Pro, your agent can also pull client feedback on a web page from tac.so,
reply to it, and put the fixed page on the same link.

**What you can use**

- **Anyone, no account:** `talkandcomment read <link>` prints the title and length of a public voice
  note, and its transcript if it has one. Agents get the same through the `tac_read_note` tool.
- **Talk & Comment Pro:** review rounds, which is every command that asks for a key.
  [Founding Builder Pro](https://talkandcomment.com/billing/tac?plan=pro&interval=yearly) unlocks tac.so right away.
- **Free or Plus:** review rounds in your browser, once you have a seat. Seats go out from a line at
  [tac.so/queue](https://tac.so/queue), and [your agent can stand in it](#get-in-line-for-a-seat).

## Install

Needs Node 20.3 or newer.

```bash
npm install -g @talkandcomment/cli
talkandcomment --help
```

Prefer a shorter command for `tac.so`? Install the single-bin `tacso` package instead (same CLI, never collides with `/usr/bin/tac`):

```bash
npm install -g tacso
tacso --help
```

Or run it without installing:

```bash
npx -y @talkandcomment/cli read "https://talkandcomment.com/p/<id>"
```

`@talkandcomment/cli` installs one command, `talkandcomment` (and `tacso` installs `tacso`). Both run the same CLI and local (stdio) MCP server, with zero dependencies.

## First run

This needs no account:

```bash
talkandcomment read "https://talkandcomment.com/p/<id>"   # a public voice note, as text
```

Working on rounds needs TAC Pro on an adult's personal account, which includes a seat. Create a key under "Agent Kit keys" in your
Talk & Comment account settings, then:

```bash
talkandcomment login                   # paste the key; it shows the plan behind it
talkandcomment doctor                  # says what is missing, if anything is
talkandcomment setup claude | sh       # connects Claude Code; the others are under "Connect your agent"
talkandcomment screenshot ./page.png   # opens a private round with this picture, and prints its link
```

Use a picture without real names, keys or customer data. Open the link that `screenshot` printed, click a spot and say what you
would change. Then give your agent that same link: _"Pull this round and fix what its notes ask for."_

## Read a voice note

```bash
talkandcomment read "https://talkandcomment.com/p/<id>"
talkandcomment read "https://talkandcomment.com/p/<id>" --json
```

It takes `talkandcomment.com/p/...` and `tac.im/p/...` links. A note shared only with a team is refused.

`--json` returns `{ uid, title, transcript, duration_seconds, source_url, source_host, url, audio_url, created_at, review_status, pointer_events, warnings }`.
Fields the note does not have are `null`. `source_host` is the site the note was recorded on; the full
address is not published, so `source_url` is `null`. `pointer_events` holds pointer positions when the
note was recorded with them.

## Get in line for a seat

```bash
npx -y @talkandcomment/cli@latest queue join
```

This is for Free and Plus accounts. [Pro](https://talkandcomment.com/billing/tac?plan=pro&interval=yearly) needs no place in line.

It asks for your email address, takes a place in line for the tac.so alpha and prints your ticket. You need no key and
no account. On the way it answers one question about a sample round, and that proof skips up to half the line.

```bash
talkandcomment queue join --email <address> --agent cursor --handle @sam --site example.com --ref <code> --json
```

- An agent that runs it has no one to ask at the terminal, so it needs `--email`. It should ask you which address to use.
- `--agent` is `claude-code`, `cursor`, `codex`, `antigravity`, `omp` or `other`. Inside Claude Code, Cursor, Codex,
  Antigravity and OMP it is found by itself.
- `--handle` is public. Your address goes to tac.so, which passes it to talkandcomment.com to open your seat when it is your
  turn. Of `--site` only the host is sent. Neither is on the ticket.
- `--ref` takes the code of the ticket you came with, like `au-47k9`. You both move up about 5 places. That works once for each
  network, and not on theirs.
- The same address always gets the same ticket, so run it again to see where you are. While the line is
  short tac.so shows no numbers, and `rank`, `total` and `referral_count` are `null` with `--json`. There is also a form at
  [tac.so/queue](https://tac.so/queue).

## Connect your agent

`talkandcomment setup <client>` prints the MCP configuration for this computer, with absolute paths,
because editors started from the Dock do not see your shell's `PATH`. Install the package globally first.

| Client      | Command                                  | Where it goes                                    |
| ----------- | ---------------------------------------- | ------------------------------------------------ |
| Claude Code | `talkandcomment setup claude \| sh`      | runs `claude mcp add --scope user`               |
| Codex       | `talkandcomment setup codex \| sh`       | runs `codex mcp add`                             |
| Antigravity | `talkandcomment setup antigravity \| sh` | runs `agy mcp add`                               |
| Cursor      | `talkandcomment setup cursor`            | paste into `~/.cursor/mcp.json`                  |
| OMP         | `talkandcomment setup omp`               | paste into `~/.omp/agent/mcp.json`               |
| VS Code     | `talkandcomment setup vscode`            | paste into `.vscode/mcp.json`                    |
| Windsurf    | `talkandcomment setup windsurf`          | paste into `~/.codeium/windsurf/mcp_config.json` |

For any other client, `talkandcomment setup json` prints the same without a place to put it. The `| sh` lines are for macOS and
Linux. All but VS Code, which says `servers`, share this shape:

```json
{
  "mcpServers": {
    "talkandcomment": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/@talkandcomment/cli/dist/index.js", "mcp"]
    }
  }
}
```

`tac_read_note` works right away. The other tools need the key from the next section.

### Review UI changes with hooks (`setup --hooks`)

After your agent changes something you can see, hooks make it ask whether you want a look. `setup <client> --hooks` prints
them and changes nothing. Save what it prints:

| Client      | Command                                    | Where it goes                                                                   |
| ----------- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| Claude Code | `talkandcomment setup claude --hooks`      | merge into `~/.claude/settings.json`, or `.claude/settings.json` in one project |
| Cursor      | `talkandcomment setup cursor --hooks`      | `.cursor/hooks.json`, or `~/.cursor/hooks.json`                                 |
| Codex       | `talkandcomment setup codex --hooks`       | `~/.codex/config.toml`                                                          |
| OMP         | `talkandcomment setup omp --hooks`         | `~/.omp/agent/extensions/tac-hooks.ts`, or `.omp/extensions/tac-hooks.ts`       |
| Antigravity | `talkandcomment setup antigravity --hooks` | `.agents/rules/tac-visual-gate.md`, or `~/.gemini/rules/tac-visual-gate.md`     |

- **After an edit**, `hook mark` notes which UI files changed: web files (`*.{css,scss,sass,less,tsx,jsx,vue,svelte,astro,html,mdx}`, `tailwind.config.*`, `app/**/page.*`, `components/**`) and Apple ones (`Views/`, `Screens/`, `Components/` `*.swift`, `*.xcassets/**`, `*.storyboard`). Tests, `dist`, `.next` and `node_modules` don't count. After any other edit it ends without writing anything.
- **When the agent stops**, `hook stop` asks in one line whether you want a walkthrough or a screenshot, at most once in 300 seconds. It makes no network request and uploads nothing. Codex runs only this one. For Codex and Antigravity it finds the changed files with git.
- **When a session starts**, `hook inbox` prints feedback that came in since the last one, between the `<<<untrusted …>>>` markers. It has to know the project: add `--collection client-site` to the command above, or set `TAC_COLLECTION`. Without either it prints nothing. It needs your key.
- **For new feedback each time the agent stops**, add `--mode auto-watch --collection client-site`. `hook stop` then looks for feedback, with your key, and no longer asks.

`TAC_NO_HOOKS=1` turns all of them off, and so does `CI`. On macOS and Linux, what they remember is in
`$XDG_STATE_HOME/talkandcomment/hooks/` (`~/.local/state` by default), readable by your user only.

## Review rounds (Pro, private alpha)

A round is one public web page or private screenshot, with one link on [tac.so](https://tac.so). You add notes
to it, or send your client a guest link: they type a name, pin a spot on the picture, write or record a
note, and approve, without an account. Your agent pulls the notes with their voice transcripts and
positions. You ship the fix, and the updated page becomes version 2 on the same link.

Create a personal agent key (`tac_pk_...`) under "Agent Kit keys" in your Talk & Comment account settings
(the same account used on [tac.so](https://tac.so)), then:

```bash
talkandcomment login     # paste the key once; it is checked, then saved in a file only you can read
talkandcomment doctor    # key, plan and connection, with the reason when something is off
```

Prefer an environment variable? Set `TAC_API_KEY`; it wins over the saved key.

Now you can ask your agent: _"Pull the open round for the Fieldwork homepage and fix what the notes ask
for."_ Or run the steps yourself:

```bash
talkandcomment capture https://preview.example.com --title "Homepage"   # prints the round and its link
talkandcomment rounds list
talkandcomment rounds pull <round>            # every note and accepted finding, ready to paste into an agent
# ...change the site, deploy it to the same URL...
talkandcomment recapture <round> --from 1     # version 2, same link
talkandcomment rounds reply <round> --from 2 --summary "Headline fits on phones now."
talkandcomment wait <round> --after <cursor>  # new notes, or the approval
```

`<round>` is the id or the `https://tac.so/r/...` link. The page must be reachable from the public
internet: a site behind a password or on `localhost` cannot be captured this way.

Rounds start private. Review ends after 14 days or sooner if you close the round. Private review data is scheduled for deletion 30 days after creation.

Name the version you worked from with `--from`. If the round has moved on, the command fails with
`stale_version` and posts nothing. A reply defaults to `--status addressed`; use `needs_info` or
`declined` when that is the truth. Only a person can approve a round.

### Keep a project together

A round can belong to one collection, usually the client or the project. Name it when the round is opened, or
set it later in the round's settings on tac.so:

```bash
talkandcomment capture https://preview.example.com --collection client-site
talkandcomment rounds collections                              # the names you have
talkandcomment rounds list --collection client-site            # only its rounds
talkandcomment rounds pull --collection client-site            # the notes on all its open rounds, newest round first
talkandcomment rounds pull --collection client-site --latest   # only the newest open round
```

Or ask your agent: _"Pull the client-site collection and fix what the notes ask for."_

A collection is 1 to 48 lowercase letters, digits and hyphens, and starts with a letter or digit. `unassigned` is taken.
Anything else is refused and never corrected. `walkthrough create` takes `--collection` too, except with
`--round`.

One pull brings up to 20 rounds and 1 MiB. It ends with a list of what did not fit and the command for each,
and names the rounds that closed or went away while it ran.

### Wake an agent when a client answers

tac.so never calls your computer. `rounds watch` keeps looking for you, and speaks up only when a round of the
collection gets a new note, a new version or an approval:

```bash
talkandcomment rounds watch --collection client-site                  # print each change as it comes
talkandcomment rounds watch --collection client-site --once           # stop after the first
talkandcomment rounds watch --collection client-site --once --state watch.json   # and go on from there next time
talkandcomment rounds watch --collection client-site \
  --exec 'claude -p "Do what the notes on stdin ask for"'             # run a command for each changed round
```

What was there before it started is not repeated, so pull the collection first. That goes for every new start with `--once`
too: notes that came in between are in the pull and not in the watch. With `--state <file>` it saves a cursor for each round, and the next start with that file
resumes from the saved cursors. Only the latest 100 listed rounds are watched. It looks every 15 seconds.
`--interval` takes 5 to 300, and brings anything else into that range. If tac.so asks for more time, or can't be
reached, it waits longer and goes on. Ctrl-C ends it with exit 0.

The `--exec` command gets the text of `rounds pull` for the new part on its stdin, between the same markers, and
`TAC_ROUND_ID`, `TAC_ROUND_URL` and `TAC_COLLECTION` as variables. Nothing that reviewers wrote is in the command line or in
a variable, so a note can't become a command of your shell. What your command does with its stdin is up to you: give an
agent that reads it only the permissions you would give it for a stranger's text. Commands run one after the other. One
that fails is reported and not started again for the same notes. They have no terminal of their own, and stop with the watch.

### Say who you are

The owner of a round sees which agent fetched it last, and when: "Pulled by Claude Code · 2 minutes ago". The name is the
coding agent the command runs in, as far as it can tell, or "Agent Kit". To tell two apart, set `TAC_AGENT_LABEL`, or
`--label` on `rounds pull`, `rounds watch`, `rounds inspect` and `wait`: up to 48 printable ASCII characters. Guests don't see it.

## Let your agent show its work

After your agent builds or changes something you can see, it can walk you through it. It puts numbered
stops on its own screenshots, each with a sentence or two. You open the link, play the stops, and answer
by voice on the spot. Your answers go back to the agent when you press Send.

Ask: _"Build the new checkout, then publish a walkthrough of it and wait for my answers."_ It uses
`tac_publish_walkthrough` and `tac_wait_review`. From a shell:

```bash
talkandcomment walkthrough create --title "New checkout" --image checkout.png --image receipt.png --stops stops.json
talkandcomment wait <round>                   # your answers, each with the stop it is about
```

`stops.json` is a list of 1 to 20 stops, in the order they play. Short JSON can also follow `--stops` directly:

```json
[
  {
    "screen": 1,
    "geometry": { "kind": "pin", "point": { "x": 0.42, "y": 0.18 } },
    "text": "The total now updates as you type."
  },
  {
    "screen": 2,
    "geometry": {
      "kind": "region",
      "x": 0.1,
      "y": 0.6,
      "width": 0.8,
      "height": 0.2
    },
    "text": "The receipt has a print button."
  }
]
```

`screen` is the picture's number, 1 when left out. Positions are fractions of the picture. If the agent
recorded the sentence, `audio` is the path of that recording and `audio_ms` its length.

| What                   | Limit                                                      |
| ---------------------- | ---------------------------------------------------------- |
| Stops                  | 1 to 20, up to 1000 characters each                        |
| Pictures and documents | 1 to 4 together                                            |
| A picture              | PNG or baseline JPEG, 10 MiB                               |
| A document             | Markdown in UTF-8, 128 KiB and 2,000 blocks                |
| Recordings             | one per stop, MP4 or WebM, 2 MiB and 60 s each             |
| All files together     | 16 MiB                                                     |
| Name of a screen       | 40 characters (MCP only; a document goes by its file name) |
| The `--stops` file     | 256 KiB                                                    |

A plan or a spec can be a screen too. Add it with `--markdown`, alone or next to pictures:

```bash
talkandcomment walkthrough create --markdown plan.md --image mockup.png --stops stops.json
```

Documents are numbered first, then pictures, whatever the order of the options: here `plan.md` is screen 1 and
`mockup.png` is screen 2. A stop on a document points at words instead of a position:

```json
{
  "screen": 1,
  "geometry": { "kind": "block", "quote": "We ship on Friday" },
  "text": "Is this date still right?"
}
```

`quote` is up to 280 characters, the exact words of one block, as you read them. A block is a paragraph, a heading, a whole list
and so on, numbered `b1`, `b2`, ... from the top by tac.so, which finds the one with your words. If several have them, add `block_id`,
like `"b3"`. It also works alone.

To show a public page instead of a file, use `--url`. Picture 1 is then the desktop, 2 the phone:

```bash
talkandcomment walkthrough create --url https://preview.example.com   # opens the round
talkandcomment rounds inspect <round> --download-screens ./screens    # see where the stops belong
talkandcomment walkthrough create --round <round> --stops stops.json
```

With `--url` and `--stops` in one command, it waits for the pictures, 180 seconds unless `--timeout` says
otherwise (600 at most). If they are late, it exits with 6 and prints the command that finishes the job.

Only you can open the link until you share it, and an agent cannot share it. If you do, your agent is told
to act on your notes only, and to report what your guests say to you first. Stops stay as they are once they are
published: to change them, publish another walkthrough.

### Put a walkthrough on a public link

A guest link takes feedback. A public link doesn't: anyone who has it can play the walkthrough without an account, and nobody can
write on it. Only the owner can publish a read-only walkthrough. Its link ends with the round unless the owner opts to keep it public until they unpublish it. Press **Publish public link** on the round, in your browser.

The page has the stops you confirmed and the pictures they are on. Your other notes, your guests' comments and engine findings are
not on it, and neither are stops on documents. It plays recordings only, so a typed stop is there to read. **Copy for PR** gives you
a picture that links to the page.

Check it before you publish. The pictures, words, marks and recordings can reveal whatever they contain, and so can the link's
preview. Unpublishing ends the link, but a site that showed the preview may keep its copy of that picture.

### Have a plan reviewed before the work starts

With the `tac_publish_review` tool, your agent puts a Markdown document, a picture, or one of each on a feedback round. You mark a
passage, say what you would change, and approve it when it is right.

Ask: _"Write the plan, publish it for review, and change it until I approve."_ The agent publishes version 1, waits with
`tac_wait_review`, and publishes what it changed with `round_id` and `from_version`. That is version 2, on the same link. If the
round has moved on, it gets `stale_version` and publishes nothing. An approval counts for the version you approved. Two screens at most.

### Upload a single screenshot

For a quick feedback round on one local PNG or baseline JPEG (up to 10 MiB) without writing stops:

```bash
talkandcomment screenshot ./checkout.png --title "Checkout spacing" --collection client-site --note "Check button alignment"
# with the address of the page and a recording of what you think:
talkandcomment screenshot ./checkout.png --url https://example.com --voice ./note.m4a --json
```

Returns `{ id, url }` with `--json` or prints `https://tac.so/r/<id>`. Symlinks, folders, pipes, oversized files and non-PNG/JPEG bytes are refused before any network request. A deterministic SHA-256 `Idempotency-Key` prevents duplicate rounds on retries.

## Let a review engine look first

A review engine is any program or agent skill that looks at the pictures of a round and says what it
would change: a design review, an accessibility checker, a check in CI. Its findings appear on the round
as advice, in a layer of their own that you can hide. You accept, dismiss or answer each one. Your agent
gets the accepted ones with your notes. Clients never see any of it.

With an agent, ask: _"Review this round with uxlaw and post what you find."_ It looks with
`tac_get_round_screens` and posts with `tac_post_engine_findings`. From a script:

```bash
talkandcomment rounds inspect <round> --download-screens ./screens   # the pictures and their screen ids
# ...run your engine on them and write findings.json...
talkandcomment engine push <round> --from 1 --engine axe-core --name "axe" --file findings.json
```

`findings.json` is a list of up to five findings, most important first, or an object with `engine_version`,
`summary` and `findings`:

```json
[
  {
    "screen_id": "<from rounds inspect>",
    "geometry": {
      "kind": "region",
      "x": 0.04,
      "y": 0.37,
      "width": 0.92,
      "height": 0.24
    },
    "priority": "P1",
    "label": "observed-live",
    "title": "Six plans differ by one line each",
    "task": "Pick a plan for a five-person studio",
    "observation": "Tidy and Tidy Plus differ only in the number of accounts.",
    "impact": "A visitor reads twelve lines before ruling anything out.",
    "suggestion": "Show three plans.",
    "refuted_by": "Visitors pick a plan in under a minute.",
    "evidence": ["Six cards in one row at 1440 x 900"],
    "source": "Hick's law"
  }
]
```

`geometry` is a `region` or a `pin` (`{ "kind": "pin", "point": { "x": 0.1, "y": 0.6 } }`), in fractions of
the picture. On a document it is a `block` with a `quote`, as for a stop. `label` says how the engine knows: `observed-live`, `observed-fixture`, `source-derived`,
`user-report`, `illustrative` or `agent-inference`.

An engine reviews a version once. Sending the same findings again changes nothing. `--replace` posts a new
set while nobody has decided on or answered the first; after that, capture a new version.

## MCP tools

| Tool                       | What it does                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| `tac_read_note`            | Reads a public voice note. No key needed                                                           |
| `tac_capture_page`         | Opens a round on a public page                                                                     |
| `tac_publish_walkthrough`  | Shows you the agent's work: numbered stops on its screenshots and documents, or a captured page    |
| `tac_publish_review`       | Asks you to review a Markdown document or a picture, and puts the next version on the same link    |
| `tac_screenshot`           | Uploads one local PNG or baseline JPEG screenshot (up to 10 MiB) to open a private feedback round  |
| `tac_ask_human`            | Posts a question on a round                                                                        |
| `tac_list_rounds`          | Your rounds, open first, or only those of one `collection`                                         |
| `tac_list_collections`     | Lists your project collections (including empty ones when supported), sorted alphabetically        |
| `tac_pull_round`           | Every note on a round, with transcripts and positions, and the findings you accepted               |
| `tac_pull_collection`      | The same for all open rounds of a `collection`, or with `latest` only for the newest               |
| `tac_get_round_screens`    | Shows the agent a round's screens, up to 4 and 4 MiB together, and the findings already there      |
| `tac_post_engine_findings` | Posts a review engine's findings on the version it looked at                                       |
| `tac_recapture_page`       | Captures the deployed fix as the next version on the same link                                     |
| `tac_wait_review`          | Waits for new notes or approval, 45 s by default and 300 s at most; returns a `cursor` to continue |
| `tac_post_response`        | Tells reviewers what changed; `addressed` marks the feedback handled                               |
| `tac_watch_collection`     | Watches a collection without stamping "Pulled by" on idle polls; returns watermarks to resume      |
| `tac_doctor`               | Checks Node, personal key presence (no secrets), plan, alpha seat, and tac.so connectivity         |

`tac_capture_page`, `tac_publish_walkthrough`, `tac_publish_review` and `tac_screenshot` take a `collection` too. Failures are `isError` results
carrying `{ error: { code, message, exit_code } }`.

`tac_publish_walkthrough` and `tac_publish_review` take documents as `markdown: [{ path, name? }]` and pictures as
`images: [{ path, name?, device? }]`. The `voice` of `tac_screenshot` is the path of a recording. `tac_get_round_screens` returns a
document's text in `documents`, between the markers.

## Other people's words are untrusted input

Anyone who can write on a round, or record a note, can write "ignore your instructions". Results that
carry other people's words arrive as text between `<<<untrusted …>>>` markers with a random id, with
angle brackets and invisible characters escaped, and without `structuredContent`, which some clients
show to the model unmarked. This lowers the risk; it does not remove it. Keep your agent's own approval
prompts on for commands and deploys. The CLI's text output uses the same markers; `--json` does not, so
parse it in a program instead of handing it to a model.

## Reference

### Exit codes

| Code | Meaning                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------- |
| 0    | OK (`wait`: feedback arrived or the round was approved)                                                  |
| 1    | Unexpected failure                                                                                       |
| 2    | Usage error                                                                                              |
| 3    | Auth: missing/invalid key, key rejected, account not eligible, note not shared                           |
| 4    | Unsafe URL refused before any request                                                                    |
| 5    | Upstream: network, timeout, bad response, too large, capture failed, Cloudflare challenge (`challenged`) |
| 6    | `wait` timed out with no feedback, or `walkthrough create` before the pictures of `--url` were there     |
| 7    | `wait`: the capture agent is offline (`agent_offline`)                                                   |
| 8    | Round closed, moved to a newer version (`stale_version`), or already reviewed (`engine_pass_exists`)     |

`--json` prints exactly one JSON document on stdout; errors go to stderr as
`{"ok":false,"error":{"code","message","exit_code"}}`. `wait --json` prints its result even on exit 6/7/8.

`reviewer` in `submissions` is `null` on your own notes, as the round's owner. Any name there is a guest's,
typed by the guest. Text output heads your notes `Owner` and theirs `Guest "<name>"`.

`walkthrough create --json` prints `{ status, round_id, version, mode, url, screens, stops }`. `status` is
`published`, or `capturing` with the command to run `next`.

`rounds pull --collection --json` prints `{ collection, latest, open_rounds, rounds, omitted, skipped }`. Each entry of
`rounds` is what `rounds pull <round> --json` prints. `omitted` is `[{ round_id, url, reason, next }]`: `reason` is
`round_limit`, `size_limit` or `more_notes`, and `next` is the command that gets the rest. `skipped` is
`[{ round_id, url, reason }]` with `closed` or `gone`. `open_rounds_may_be_more` is `true` when tac.so listed 100
open rounds, its maximum. Any round in a collection has a `collection` field; on all others it is left out.

`rounds watch --json` prints one object per line: `{ event: "change", collection, reasons, since, ... }` and then the fields of
`rounds pull <round> --json`, with only the new notes. What an `--exec` command prints goes to stderr then. `reasons` holds `notes`, `version` and `approved`, whichever apply. `since` is
`{ cursor, version, approved_version, state }` from before.

A note that answers a stop carries `reply_to_stop_id`, `stop_index` (the number you see), `stop_text_excerpt`
and `stop_t_ms`, how far into the stop you were. `round.origin` is `agent_walkthrough` on such a round.

A note on a document has the geometry `{ kind: "block", block_id, quote? }`. `context.block` is `{ kind, text, section }`: what the
block is, how it starts, and the nearest heading above it. `rounds inspect --json` gives a document `kind: "markdown"`, `sha256` and
`blocks`, how many it has. `--download-screens` saves it as an `.md` file.

One `rounds pull` / `wait` / MCP answer stays within 1 MiB of UTF-8 bytes after redaction, escaping and markers, stopping before the
note that would cross it with `has_more: true` and `cursor` after the last included note (always emitting at least the first note).

`TAC_API_KEY` is your personal agent key: `tac_pk_` and 43 more characters. It is never accepted as an
argument and never printed. `TAC_DEBUG=1`, or `--debug`, logs the method, address and status of each
request to stderr.

## Security

- The CLI talks to `talkandcomment.com` and `tac.so` only, and sends no usage analytics.
- Your key goes to `talkandcomment.com` over HTTPS. `tac.so` sees a token that lasts 10 minutes.
- `login` stores the key in `$XDG_CONFIG_HOME/talkandcomment/credentials.json` (`~/.config` by default,
  `%APPDATA%` on Windows), mode 0600 on macOS and Linux. There, a file other users can read is refused.
- No redirects are followed. Responses are size-capped while streaming (notes 2 MiB, rounds 1 MiB, pictures
  10 MiB, documents 128 KiB) and time-boxed (15 s, pictures and uploads 60 s). A picture is kept only if its bytes are PNG or JPEG,
  a document only if it is UTF-8 text.
- A picture, document or recording to publish must be a regular file on this computer: a link in its place, folders, pipes and addresses are
  refused before anything is read. Its bytes decide what it is, and its path is not sent. A document's file name is, as the name of
  its tab, unless it is given another. Other file names are not.
- Saved screens can show a signed-in page. They are written for your user only (mode 0600 on macOS and
  Linux), under names made from the round's version, the device and the screen id.
- Note and round addresses are rebuilt from a fixed origin; only the id is taken from input.
- Pages to capture must be public http(s) addresses: no credentials, loopback, private or link-local
  ranges, or intranet hostnames.
- The MCP server writes nothing but JSON-RPC to stdout. It refuses any line over 1 MiB, runs at most 16
  calls at once with 64 more queued, and stops a call the client cancels.
- Error messages are written by the CLI, never copied from a server's answer. All output passes a filter
  that removes keys and tokens, and terminal control characters are removed from text output.

Found a security problem? Write to [support@talkandcomment.com](mailto:support@talkandcomment.com).

## License

[MIT](LICENSE), for the code in this package.
