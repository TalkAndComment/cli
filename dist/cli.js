import { roundReference } from './artifact.js';
import { resolveKey } from './credentials.js';
import { doctor, planName, roundsText } from './doctor.js';
import { EdgeClient, LIMITS, PERSONAL_KEY } from './edge-client.js';
import { AgentKitError, asAgentKitError, EXIT } from './errors.js';
import { serveMcp } from './mcp/server.js';
import { readNote } from './read.js';
import { redact } from './redact.js';
import { launchFor, MCP_CLIENTS, setupText } from './setup.js';
import { fence, plainText, safeJson } from './untrusted.js';
import { resolveBaseUrl, resolveEdgeUrl } from './url-policy.js';
import { VERSION } from './version.js';
export const WAIT_DEFAULTS = { timeoutMs: 10 * 60_000, maxTimeoutMs: 60 * 60_000, intervalMs: 5_000, minIntervalMs: 1_000, maxIntervalMs: 60_000 };
const BOOLEAN_FLAGS = { json: true, 'allow-local': true, help: true, version: true, debug: true };
const VALUE_FLAGS = { format: true, title: true, prompt: true, choice: true, timeout: true, interval: true, after: true, summary: true, status: true, from: true };
const COMMAND_FLAGS = {
    read: ['format'],
    capture: ['title'],
    recapture: ['from'],
    ask: ['prompt', 'choice', 'from'],
    wait: ['timeout', 'interval', 'after'],
    respond: ['summary', 'status', 'from'],
    'rounds list': [],
    'rounds pull': ['after'],
    'rounds reply': ['summary', 'status', 'from'],
    login: [],
    logout: [],
    whoami: [],
    doctor: [],
    setup: [],
    mcp: [],
};
const HELP = {
    '': `talkandcomment ${VERSION} - read Talk & Comment voice notes and run tac.so review rounds

Usage: talkandcomment <command> [options]

No key needed:
  read <url-or-uid>              Read a public voice note (talkandcomment.com/p/<id> or tac.im/p/<id>)
  setup <client>                 Print the MCP setup for ${MCP_CLIENTS.join(', ')}
  mcp                            Serve everything here as MCP tools over stdio

Your key (Pro, with a seat in the private alpha):
  login                          Save your personal agent key on this computer
  doctor                         Check the key, the plan and the connection to tac.so
  whoami, logout                 Show the account behind the key; delete the saved key

Review rounds (Pro, with a seat in the private alpha):
  rounds list                    List your open and closed rounds
  rounds pull <round>            Print every note on a round, ready to hand to an agent
  rounds reply <round>           Tell reviewers what changed; marks the feedback addressed
  capture <url>                  Capture a public page and open a round
  recapture <round> --from <n>   Capture the updated page as the next version on the same link
  ask <round> --prompt ..        Ask reviewers a question
  wait <round>                   Wait for feedback or approval (bounded; see exit codes)
  respond <round>                Same as rounds reply

<round> is a round id or its https://tac.so/r/... link.

Global options:
  --json         Print one JSON document on stdout (errors as JSON on stderr)
  --allow-local  Development only: allow loopback TAC_BASE_URL/TAC_EDGE_URL and capture targets
  --debug        Log request lines (method, origin, path, status) to stderr
  --help, -h     Show help (also: talkandcomment <command> --help)
  --version      Show the version

Environment:
  TAC_API_KEY    tac_pk_ personal agent key (Pro). Wins over the key saved by login; never printed.

Exit codes: 0 ok, 1 failure, 2 usage, 3 auth, 4 unsafe URL, 5 upstream, 6 wait timed out,
            7 agent offline, 8 round closed or moved to a newer version`,
    read: `Usage: talkandcomment read <url-or-uid> [--format json|md] [--json]

Fetches /p/<uid>.json (or .md) from talkandcomment.com and prints the title, duration and
transcript. Only TAC note links are accepted; the request always goes to a TAC origin.`,
    capture: `Usage: talkandcomment capture <url> [--title <text>] [--json]

Queues a capture of a public http(s) page on tac.so and opens a review round.
Prints the round id and its link.`,
    recapture: `Usage: talkandcomment recapture <round_id> --from <version> [--json]

Queues a new capture of the same public URL on the same private review link.
Use the version from wait. A stale version never creates a round or retries.`,
    ask: `Usage: talkandcomment ask <round_id> --prompt <text> [--choice <text> ...] [--from <version>] [--json]

Posts the question reviewers answer on the round (prompt up to ${LIMITS.prompt} characters).`,
    wait: `Usage: talkandcomment wait <round_id> [--timeout <seconds>] [--interval <seconds>] [--after <cursor>] [--json]

Polls until reviewers send feedback, the round is approved or closed, or the timeout passes
(default ${WAIT_DEFAULTS.timeoutMs / 1000}s, max ${WAIT_DEFAULTS.maxTimeoutMs / 1000}s). Pass the printed cursor as --after next time.
Exit 0 feedback/approved, 6 timed out, 7 agent offline, 5 capture failed, 8 round closed.`,
    respond: `Usage: talkandcomment respond <round_id> --summary <text> [--status addressed|needs_info|declined] [--from <version>] [--json]

Writes the agent's receipt (what changed, what is next) back to the round.`,
    rounds: `Usage: talkandcomment rounds list | pull <round> | reply <round> --summary <text>

See talkandcomment rounds <command> --help.`,
    'rounds list': `Usage: talkandcomment rounds list [--json]

Lists up to 100 unexpired rounds, open first, with their status and review link.`,
    'rounds pull': `Usage: talkandcomment rounds pull <round> [--after <cursor>] [--json]

Prints every note on the round: text, voice transcript, version and where it points on the screen.
The notes come between markers because other people wrote them. Pass the printed cursor as --after
to get only what is new.`,
    'rounds reply': `Usage: talkandcomment rounds reply <round> --summary <text> [--status addressed|needs_info|declined] [--from <version>] [--json]

Posts what changed. Status defaults to addressed. Pass --from with the version you worked from once
the round is past version 1. Only a person can approve a round.`,
    login: `Usage: talkandcomment login

Asks for your tac_pk_ key without echoing it, checks it with talkandcomment.com, then saves it in a
file only you can read. In a script, pipe it in: the key is never accepted as an argument.`,
    logout: `Usage: talkandcomment logout

Deletes the saved key from this computer. Revoke it under Agent Kit keys in your TAC settings to disable it everywhere.`,
    whoami: `Usage: talkandcomment whoami [--json]

Shows the plan, limits and account id behind the key.`,
    doctor: `Usage: talkandcomment doctor [--json]

Checks Node, the key, the plan and the connection to tac.so. Exits with the code of the first
failed check. Prints no secrets, so its output is safe to share.`,
    setup: `Usage: talkandcomment setup ${MCP_CLIENTS.join('|')}

Prints the MCP configuration for one client. It contains no key. tac_read_note
works without one; the other tools need talkandcomment login.`,
    mcp: `Usage: talkandcomment mcp [--allow-local]

Serves the tac_* tools over stdio (newline-delimited JSON-RPC) for an MCP client. Uses the key from
TAC_API_KEY or talkandcomment login. talkandcomment setup prints the client configuration.`,
};
function parseArgs(argv) {
    const flags = new Map();
    const positionals = [];
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i] ?? '';
        if (token === '-h') {
            flags.set('help', ['']);
            continue;
        }
        if (token === '--') {
            positionals.push(...argv.slice(i + 1));
            break;
        }
        if (!token.startsWith('--')) {
            positionals.push(token);
            continue;
        }
        const eq = token.indexOf('=');
        const name = token.slice(2, eq === -1 ? undefined : eq);
        if (Object.hasOwn(BOOLEAN_FLAGS, name)) {
            if (eq !== -1)
                throw new AgentKitError('usage', `--${name} takes no value.`);
            flags.set(name, ['']);
        }
        else if (Object.hasOwn(VALUE_FLAGS, name)) {
            const value = eq === -1 ? argv[++i] : token.slice(eq + 1);
            if (value === undefined)
                throw new AgentKitError('usage', `--${name} needs a value.`);
            flags.set(name, [...(flags.get(name) ?? []), value]);
        }
        else {
            throw new AgentKitError('usage', `Unknown option --${name.slice(0, 40)}.`);
        }
    }
    const [first = '', ...rest] = positionals;
    const command = first === 'rounds' && rest.length ? `rounds ${rest.shift()}` : first;
    return { command, positionals: rest, flags };
}
function one(parsed, name) {
    const values = parsed.flags.get(name);
    if (values && values.length > 1)
        throw new AgentKitError('usage', `--${name} was given more than once.`);
    return values?.[0];
}
function seconds(value, name, fallbackMs, minMs, maxMs) {
    if (value === undefined)
        return fallbackMs;
    const n = Number(value);
    if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n) || n * 1000 < minMs || n * 1000 > maxMs) {
        throw new AgentKitError('usage', `--${name} must be between ${minMs / 1000} and ${maxMs / 1000} seconds.`);
    }
    return Math.round(n * 1000);
}
function fromVersion(parsed) {
    const value = one(parsed, 'from');
    if (value === undefined)
        return undefined;
    if (!/^[1-9][0-9]{0,9}$/.test(value))
        throw new AgentKitError('usage', 'Use --from with the version you reviewed.');
    return Number(value);
}
function cursorFlag(parsed) {
    const value = one(parsed, 'after');
    if (value !== undefined && !/^\d{1,15}$/.test(value))
        throw new AgentKitError('usage', '--after must be a cursor from an earlier wait or pull.');
    return value === undefined ? 0 : Number(value);
}
function positional(parsed, what) {
    if (parsed.positionals.length !== 1 || !parsed.positionals[0])
        throw new AgentKitError('usage', `${parsed.command} takes exactly one ${what}. See talkandcomment ${parsed.command} --help.`);
    return parsed.positionals[0];
}
function formatDuration(seconds) {
    if (seconds === null)
        return 'unknown length';
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
function noteText(note) {
    return [
        `Voice note · ${formatDuration(note.duration_seconds)} · ${note.url}`,
        '',
        fence([`# ${note.title ?? 'Untitled'}`, ...(note.source_host ? [`Recorded on ${note.source_host}`] : []), '', note.transcript ?? '(no transcript yet)'].join('\n')),
        ...(note.pointer_events ? ['', `pointer positions: ${note.pointer_events.events.length} events`] : []),
        ...(note.warnings.length ? ['', `warnings: ${note.warnings.join(', ')}`] : []),
    ].join('\n');
}
const WAIT_LINES = {
    feedback: 'Reviewers sent feedback.',
    approved: 'The round was approved.',
    agent_offline: 'The capture agent is offline; the round has no snapshot yet.',
    capture_failed: 'The page capture failed.',
    closed: 'The round is closed to new feedback.',
    timeout: 'No feedback before the timeout.',
};
export const WAIT_EXIT = {
    feedback: EXIT.ok,
    approved: EXIT.ok,
    agent_offline: EXIT.agent_offline,
    capture_failed: EXIT.upstream,
    closed: EXIT.round_closed,
    timeout: EXIT.wait_timeout,
};
const percent = (n) => `${Math.round(n * 100)}%`;
function whereText(geometry) {
    if (!geometry)
        return null;
    if (geometry.kind === 'pin')
        return `pin ${percent(geometry.point.x)} across, ${percent(geometry.point.y)} down`;
    const { x, y, w, h } = geometry.box;
    return `drawing ${percent(x)}-${percent(x + w)} across, ${percent(y)}-${percent(y + h)} down`;
}
function noteLines(note, version) {
    const facts = [
        `v${version}`,
        note.voice_ms === null ? null : `voice ${formatDuration(note.voice_ms / 1000)}`,
        whereText(note.geometry),
        note.context ? `on a ${note.context.viewport.w}x${note.context.viewport.h} screenshot` : null,
        note.screen_id ? `screen ${note.screen_id}` : null,
    ].filter(fact => fact !== null);
    const body = [note.text, note.transcript ? `(voice) ${note.transcript}` : ''].filter(Boolean).join('\n');
    return [`- [${facts.join(' · ')}]`, ...(body || '(no text)').split('\n').map(line => `  ${line}`)];
}
function feedbackText(page, lead) {
    const { round } = page;
    const state = round.approved_version ? `Approved v${round.approved_version}` : round.version ? `Version ${round.version}, ${round.state}` : round.state;
    const lines = [...(lead ? [lead] : []), `Round ${round.id} · ${state} · ${round.url}`];
    const quoted = [
        ...(round.title ? [`Title: ${round.title}`] : []),
        ...page.submissions.flatMap(s => [`${s.reviewer ?? 'Reviewer'} · ${s.created_at}`, ...s.notes.flatMap(note => noteLines(note, s.version))]),
    ];
    if (quoted.length)
        lines.push('', fence(quoted.join('\n')));
    lines.push('', `cursor: ${page.cursor}${page.has_more ? ' (more notes waiting; run again with --after)' : ''}`);
    return lines.join('\n');
}
function roundsListText(rounds) {
    if (!rounds.length)
        return 'No rounds yet. Open one with talkandcomment capture <url>.';
    return fence(rounds
        .map(r => `${r.url}\n  ${r.status.replaceAll('_', ' ')}${r.version ? ` · v${r.version}` : ''}${r.approved_version ? ` · approved v${r.approved_version}` : ''} · ${r.title ? `${r.title} · ` : ''}${r.page_url}`)
        .join('\n'));
}
const identityText = (who) => `${planName(who.tier)} · Agent Kit ${who.agent_kit ? 'on' : 'off'} · ${roundsText(who.rounds_active)}\nAccount ${who.account_id ?? 'unknown'}`;
export async function runCli(argv, io) {
    const json = argv.includes('--json');
    const secrets = new Set([io.env.TAC_API_KEY]);
    const write = (stream, text) => io[stream](`${redact(plainText(text), secrets)}\n`);
    try {
        const parsed = parseArgs(argv);
        if (parsed.flags.has('version')) {
            write('stdout', json ? JSON.stringify({ version: VERSION }) : VERSION);
            return EXIT.ok;
        }
        const help = Object.hasOwn(HELP, parsed.command) ? HELP[parsed.command] : undefined;
        if (parsed.flags.has('help') || !parsed.command) {
            if (help === undefined)
                throw new AgentKitError('usage', `Unknown command "${parsed.command.slice(0, 40)}".`);
            write('stdout', help);
            return parsed.command || parsed.flags.has('help') ? EXIT.ok : EXIT.usage;
        }
        if (parsed.command === 'rounds')
            throw new AgentKitError('usage', 'rounds needs a command: list, pull or reply.');
        const allowed = Object.hasOwn(COMMAND_FLAGS, parsed.command) ? COMMAND_FLAGS[parsed.command] : undefined;
        if (!allowed)
            throw new AgentKitError('usage', `Unknown command "${parsed.command.slice(0, 40)}". Run talkandcomment --help.`);
        for (const name of parsed.flags.keys()) {
            if (!Object.hasOwn(BOOLEAN_FLAGS, name) && !allowed.includes(name))
                throw new AgentKitError('usage', `${parsed.command} does not take --${name}.`);
        }
        const allowLocal = parsed.flags.has('allow-local');
        const debug = parsed.flags.has('debug') || io.env.TAC_DEBUG === '1' ? (line) => write('stderr', `[debug] ${line}`) : undefined;
        const baseUrl = resolveBaseUrl(io.env.TAC_BASE_URL, allowLocal);
        const http = { fetch: io.fetch, signal: io.signal, debug };
        const clientOptions = () => ({ baseUrl, edgeUrl: resolveEdgeUrl(io.env.TAC_EDGE_URL, allowLocal), allowLocal, ...http, now: io.now, sleep: io.sleep });
        const key = async () => {
            const resolved = await resolveKey(io.env, io.credentials, baseUrl);
            secrets.add(resolved.apiKey);
            return resolved;
        };
        const client = async () => new EdgeClient({ ...clientOptions(), apiKey: (await key()).apiKey });
        const print = (value, text) => write('stdout', json ? safeJson(value, 2) : text);
        switch (parsed.command) {
            case 'read': {
                const format = one(parsed, 'format') ?? 'json';
                if (format !== 'json' && format !== 'md')
                    throw new AgentKitError('usage', '--format is json or md.');
                const note = await readNote(positional(parsed, 'note link or uid'), { baseUrl, allowLocal, format: format, http });
                print(note, noteText(note));
                return EXIT.ok;
            }
            case 'capture': {
                const round = await (await client()).capture(positional(parsed, 'page URL'), one(parsed, 'title'));
                print(round, `Round ${round.id} opened${round.version ? ` · v${round.version}` : ''} (${round.snapshot?.state ?? round.state}).\nRound link: ${round.url}`);
                return EXIT.ok;
            }
            case 'recapture': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const from = fromVersion(parsed);
                if (from === undefined)
                    throw new AgentKitError('usage', 'recapture needs --from <version>.');
                const round = await (await client()).recapture(roundId, from);
                print(round, `Round ${round.id} · v${round.version} (${round.snapshot?.state ?? round.state})\n${round.url}`);
                return EXIT.ok;
            }
            case 'ask': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const prompt = one(parsed, 'prompt');
                if (prompt === undefined)
                    throw new AgentKitError('usage', 'ask needs --prompt <text>.');
                const receipt = await (await client()).ask(roundId, prompt, parsed.flags.get('choice') ?? [], fromVersion(parsed));
                print({ round_id: roundId, question: receipt }, `Question ${receipt.id} posted to round ${roundId}.`);
                return EXIT.ok;
            }
            case 'wait': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const timeoutMs = seconds(one(parsed, 'timeout'), 'timeout', WAIT_DEFAULTS.timeoutMs, 0, WAIT_DEFAULTS.maxTimeoutMs);
                const intervalMs = seconds(one(parsed, 'interval'), 'interval', WAIT_DEFAULTS.intervalMs, WAIT_DEFAULTS.minIntervalMs, WAIT_DEFAULTS.maxIntervalMs);
                const after = cursorFlag(parsed);
                const result = await (await client()).wait(roundId, { timeoutMs, intervalMs, after });
                print(result, feedbackText(result, WAIT_LINES[result.status]));
                return WAIT_EXIT[result.status];
            }
            case 'rounds list': {
                if (parsed.positionals.length)
                    throw new AgentKitError('usage', 'rounds list takes no arguments.');
                const rounds = await (await client()).rounds();
                print({ rounds }, roundsListText(rounds));
                return EXIT.ok;
            }
            case 'rounds pull': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const after = cursorFlag(parsed);
                const page = await (await client()).pull(roundId, after);
                print(page, page.submissions.length ? feedbackText(page) : feedbackText(page, after ? 'No new notes.' : 'No notes yet.'));
                return EXIT.ok;
            }
            case 'login': {
                if (parsed.positionals.length)
                    throw new AgentKitError('usage', 'login takes no arguments. Paste the key when asked, or pipe it in.');
                if (!io.credentials || !io.readSecret)
                    throw new AgentKitError('usage', 'login needs a terminal or a piped key.');
                const apiKey = (await io.readSecret()).trim();
                if (!apiKey)
                    throw new AgentKitError('usage', 'No key entered. Nothing was saved.');
                secrets.add(apiKey);
                if (!PERSONAL_KEY.test(apiKey))
                    throw new AgentKitError('invalid_api_key', 'That is not a tac_pk_ personal agent key. Create one under Agent Kit keys in your TAC settings.');
                const who = await new EdgeClient({ ...clientOptions(), apiKey }).identity();
                await io.credentials.save({ api_key: apiKey, base_url: baseUrl });
                const shadowed = io.env.TAC_API_KEY ? '\nTAC_API_KEY is also set and takes priority over the saved key.' : '';
                print({ ...who, file: io.credentials.file }, `Key saved in ${io.credentials.file}\n${identityText(who)}${shadowed}\nNext: talkandcomment setup <client> (${MCP_CLIENTS.join(', ')})`);
                return EXIT.ok;
            }
            case 'logout': {
                const removed = (await io.credentials?.remove()) ?? false;
                print({ removed }, removed ? 'Saved key deleted from this computer.' : 'No saved key on this computer.');
                return EXIT.ok;
            }
            case 'whoami': {
                const { apiKey, source } = await key();
                const who = await new EdgeClient({ ...clientOptions(), apiKey }).identity();
                print({ ...who, key_source: source }, `${identityText(who)}\nKey from ${source === 'login' ? io.credentials?.file : source}`);
                return EXIT.ok;
            }
            case 'doctor': {
                const checks = await doctor(clientOptions(), key, io.node?.version ?? process.versions.node);
                const failed = checks.find(check => !check.ok);
                print({ ok: !failed, checks }, checks.map(check => `${check.ok ? 'ok  ' : 'FAIL'}  ${check.name.padEnd(7)}  ${check.detail}`).join('\n'));
                return failed?.exit_code ?? EXIT.ok;
            }
            case 'setup': {
                const target = MCP_CLIENTS.find(name => name === parsed.positionals[0]);
                if (!target || parsed.positionals.length !== 1)
                    throw new AgentKitError('usage', `setup takes one client: ${MCP_CLIENTS.join(', ')}.`);
                const launch = launchFor(io.node?.path ?? process.execPath, io.node?.script ?? 'talkandcomment');
                print({ client: target, ...launch }, setupText(target, launch));
                return EXIT.ok;
            }
            case 'rounds reply':
            case 'respond': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const summary = one(parsed, 'summary');
                if (summary === undefined)
                    throw new AgentKitError('usage', `${parsed.command} needs --summary <text>.`);
                const status = one(parsed, 'status') ?? 'addressed';
                if (status !== 'addressed' && status !== 'needs_info' && status !== 'declined')
                    throw new AgentKitError('usage', '--status is addressed, needs_info or declined.');
                const receipt = await (await client()).respond(roundId, summary, status, fromVersion(parsed));
                print({ round_id: roundId, response: receipt }, `Response ${receipt.id} posted to round ${roundId}.`);
                return EXIT.ok;
            }
            case 'mcp': {
                if (parsed.positionals.length)
                    throw new AgentKitError('usage', 'mcp takes no arguments.');
                if (!io.stdin)
                    throw new AgentKitError('usage', 'mcp needs a stdin stream.');
                await serveMcp(io.stdin, text => io.stdout(text), { env: io.env, credentials: io.credentials, onSecret: secret => secrets.add(secret), fetch: io.fetch, allowLocal, debug, now: io.now, sleep: io.sleep, signal: io.signal });
                return EXIT.ok;
            }
        }
        throw new AgentKitError('usage', 'Unknown command.');
    }
    catch (error) {
        const failure = asAgentKitError(error);
        write('stderr', json
            ? safeJson({ ok: false, error: { code: failure.code, message: failure.message, exit_code: failure.exitCode } })
            : `talkandcomment: ${failure.message}`);
        return failure.exitCode;
    }
}
