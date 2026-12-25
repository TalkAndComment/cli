# @talkandcomment/cli

Read a [Talk & Comment](https://talkandcomment.com) voice note from your terminal, or let your coding
agent read it. With a seat in the tac.so alpha, your agent can also pull client feedback on a web page,
reply to it, and put the fixed page on the same link.

**What you can use**

- **Anyone, no account:** `talkandcomment read <link>` prints the title and length of a public voice
  note, and its transcript if it has one. Agents get the same through the `tac_read_note` tool.
- **Talk & Comment Pro with a seat in the private alpha:** review rounds, which is every command that asks
  for a key. Pro alone is not enough. To ask for a seat, write to
  [support@talkandcomment.com](mailto:support@talkandcomment.com?subject=tac.so%20alpha%20seat).

## Install

Needs Node 20.3 or newer.

```bash
npm install -g @talkandcomment/cli
talkandcomment --help
```

Or run it without installing:

```bash
npx -y @talkandcomment/cli read https://talkandcomment.com/p/<id>
```

The package installs one command, `talkandcomment`, which is also a local (stdio) MCP server. It has no
dependencies.

## Read a voice note

```bash
talkandcomment read https://talkandcomment.com/p/<id>
talkandcomment read https://talkandcomment.com/p/<id> --json
```

It takes `talkandcomment.com/p/...` and `tac.im/p/...` links. A note shared only with a team is refused.

`--json` returns `{ uid, title, transcript, duration_seconds, source_url, source_host, url, audio_url, created_at, review_status, pointer_events, warnings }`.
Fields the note does not have are `null`. `source_host` is the site the note was recorded on; the full
address is not published, so `source_url` is `null`. `pointer_events` holds pointer positions when the
note was recorded with them.

## Connect your agent

`talkandcomment setup <client>` prints the MCP configuration for this computer, with absolute paths,
because editors started from the Dock do not see your shell's `PATH`. Install the package globally first.

| Client      | Command                                  | Where it goes                      |
| ----------- | ---------------------------------------- | ---------------------------------- |
| Claude Code | `talkandcomment setup claude \| sh`      | runs `claude mcp add --scope user` |
| Codex       | `talkandcomment setup codex \| sh`       | runs `codex mcp add`               |
| Antigravity | `talkandcomment setup antigravity \| sh` | runs `agy mcp add`                 |
| Cursor      | `talkandcomment setup cursor`            | paste into `~/.cursor/mcp.json`    |
| OMP         | `talkandcomment setup omp`               | paste into `~/.omp/agent/mcp.json` |

The `| sh` lines are for macOS and Linux. Cursor and OMP share this shape:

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

## Review rounds (Pro, private alpha)

A round is one public web page, captured on desktop and phone, with one link on `tac.so`. You add notes
to it, or send your client a guest link: they type a name, pin a spot on the picture, write or record a
note, and approve, without an account. Your agent pulls the notes with their voice transcripts and
positions. You ship the fix, and the updated page becomes version 2 on the same link.

Create a personal agent key (`tac_pk_...`) under "Agent Kit keys" in your Talk & Comment settings, then:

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
talkandcomment rounds pull <round>            # every note, ready to paste into an agent
# ...change the site, deploy it to the same URL...
talkandcomment recapture <round> --from 1     # version 2, same link
talkandcomment rounds reply <round> --from 2 --summary "Headline fits on phones now."
talkandcomment wait <round> --after <cursor>  # new notes, or the approval
```

`<round>` is the id or the `https://tac.so/r/...` link. The page must be reachable from the public
internet: a site behind a password or on `localhost` cannot be captured this way. A round closes 14 days
after it was opened.

Name the version you worked from with `--from`. If the round has moved on, the command fails with
`stale_version` and posts nothing. A reply defaults to `--status addressed`; use `needs_info` or
`declined` when that is the truth. Only a person can approve a round.

## MCP tools

| Tool                 | What it does                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `tac_read_note`      | Reads a public voice note. No key needed                                                           |
| `tac_list_rounds`    | Your rounds, open first                                                                            |
| `tac_pull_round`     | Every note on a round, with transcripts and positions                                              |
| `tac_recapture_page` | Captures the deployed fix as the next version on the same link                                     |
| `tac_post_response`  | Tells reviewers what changed; `addressed` marks the feedback handled                               |
| `tac_wait_review`    | Waits for new notes or approval, 45 s by default and 300 s at most; returns a `cursor` to continue |
| `tac_capture_page`   | Opens a round on a public page                                                                     |
| `tac_ask_human`      | Posts a question on a round                                                                        |

Failures are `isError` results carrying `{ error: { code, message, exit_code } }`.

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
| 6    | `wait` timed out with no feedback                                                                        |
| 7    | `wait`: the capture agent is offline (`agent_offline`)                                                   |
| 8    | Round closed, or moved to a newer version (`stale_version`)                                              |

`--json` prints exactly one JSON document on stdout; errors go to stderr as
`{"ok":false,"error":{"code","message","exit_code"}}`. `wait --json` prints its result even on exit 6/7/8.

`TAC_API_KEY` is your personal agent key: `tac_pk_` and 43 more characters. It is never accepted as an
argument and never printed. `TAC_DEBUG=1`, or `--debug`, logs the method, address and status of each
request to stderr.

## Security

- The CLI talks to `talkandcomment.com` and `tac.so` only, and sends no usage analytics.
- Your key goes to `talkandcomment.com` over HTTPS. `tac.so` sees a token that lasts 10 minutes.
- `login` stores the key in `$XDG_CONFIG_HOME/talkandcomment/credentials.json` (`~/.config` by default,
  `%APPDATA%` on Windows), mode 0600 on macOS and Linux. There, a file other users can read is refused.
- No redirects are followed. Responses are size-capped while streaming (notes 2 MiB, rounds 1 MiB) and
  time-boxed (15 s).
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
