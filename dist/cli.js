import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { roundReference } from './artifact.js';
import { resolveKey } from './credentials.js';
import { doctor, planName, roundsText } from './doctor.js';
import { EdgeClient, LIMITS, PERSONAL_KEY } from './edge-client.js';
import { ENGINE_LIMITS, ENGINE_SCHEMA, readEnginePass } from './engine.js';
import { AgentKitError, asAgentKitError, EXIT } from './errors.js';
import { serveMcp } from './mcp/server.js';
import { readNote } from './read.js';
import { redact } from './redact.js';
import { launchFor, MCP_CLIENTS, setupText } from './setup.js';
import { fence, plainText, safeJson } from './untrusted.js';
import { resolveBaseUrl, resolveEdgeUrl } from './url-policy.js';
import { VERSION } from './version.js';
export const WAIT_DEFAULTS = { timeoutMs: 10 * 60_000, maxTimeoutMs: 60 * 60_000, intervalMs: 5_000, minIntervalMs: 1_000, maxIntervalMs: 60_000 };
const GLOBAL_FLAGS = ['json', 'allow-local', 'help', 'version', 'debug'];
const BOOLEAN_FLAGS = { json: true, 'allow-local': true, help: true, version: true, debug: true, replace: true };
const VALUE_FLAGS = {
    format: true, title: true, prompt: true, choice: true, timeout: true, interval: true, after: true, summary: true, status: true, from: true,
    'download-screens': true, engine: true, name: true, file: true,
};
const COMMAND_FLAGS = {
    read: ['format'],
    capture: ['title'],
    recapture: ['from'],
    ask: ['prompt', 'choice', 'from'],
    wait: ['timeout', 'interval', 'after'],
    respond: ['summary', 'status', 'from'],
    'rounds list': [],
    'rounds pull': ['after'],
    'rounds inspect': ['download-screens'],
    'rounds reply': ['summary', 'status', 'from'],
    'engine push': ['from', 'engine', 'name', 'file', 'replace'],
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
  rounds inspect <round>         Show a round's screens, save them, and list review findings
  engine push <round> --from ..  Post a review engine's findings; you accept or dismiss each one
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
            7 agent offline, 8 round closed, moved to a newer version, or already reviewed by the engine`,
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
    rounds: `Usage: talkandcomment rounds list | pull <round> | inspect <round> | reply <round> --summary <text>

See talkandcomment rounds <command> --help.`,
    'rounds list': `Usage: talkandcomment rounds list [--json]

Lists up to 100 unexpired rounds, open first, with their status and review link.`,
    'rounds pull': `Usage: talkandcomment rounds pull <round> [--after <cursor>] [--json]

Prints every note on the round: text, voice transcript, version and where it points on the screen.
Findings from a review engine that someone accepted come with them, every time. All of it is between
markers because other people wrote it. Pass the printed cursor as --after to get only new notes.`,
    'rounds inspect': `Usage: talkandcomment rounds inspect <round> [--download-screens <dir>] [--json]

Lists the screens of the round's latest version with their ids, and every finding review engines left on
it, decided or not. --download-screens saves the pictures in <dir>, private screenshots included.`,
    engine: `Usage: talkandcomment engine push <round> --from <version> --engine <id> --file <findings.json>

See talkandcomment engine push --help.`,
    'engine push': `Usage: talkandcomment engine push <round> --from <version> --engine <id> [--name <label>] --file <findings.json> [--replace] [--json]

Posts up to ${ENGINE_LIMITS.findings} findings from a review engine on the version it looked at. They are advice: the round's owner
accepts or dismisses each one on the page, and rounds pull returns the accepted ones. Clients never see them.

The file is ${ENGINE_SCHEMA} JSON: a list of findings, or { "engine_version", "summary", "findings" }.
A finding: { "screen_id", "geometry", "priority": "P1|P2|P3", "label", "title", "task", "observation", "impact",
"suggestion", "refuted_by", "evidence": [], "source" }. Take screen_id from rounds inspect. geometry is
{ "kind": "region", "x", "y", "width", "height" } or { "kind": "pin", "point": { "x", "y" } }, from 0 to 1.

An engine reviews a version once. Sending the same file again changes nothing. --replace posts a new set
while nobody has decided on or answered the first.`,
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
    const command = (first === 'rounds' || first === 'engine') && rest.length ? `${first} ${rest.shift()}` : first;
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
    const { x, y, w, h } = geometry.kind === 'region' ? { ...geometry, w: geometry.width, h: geometry.height } : geometry.box;
    return `${geometry.kind} ${percent(x)}-${percent(x + w)} across, ${percent(y)}-${percent(y + h)} down`;
}
const indented = (text) => text.split('\n').map(line => `  ${line}`);
function findingLines(finding, decided) {
    const facts = [finding.ref, finding.engine_name, finding.priority, finding.label, `v${finding.version}`, whereText(finding.geometry), `screen ${finding.screen_id}`, ...(decided ? [finding.disposition] : [])];
    const parts = [['Observed', finding.observation], ['Why it matters', finding.impact], ['Suggested change', finding.suggestion], ['Task', finding.task],
        ['Wrong if', finding.refuted_by], ['Evidence', finding.evidence.join('; ')], ['Source', finding.source]];
    return [`- [${facts.join(' · ')}]`, ...indented([finding.title, ...parts.filter(([, text]) => text).map(([name, text]) => `${name}: ${text}`)].join('\n'))];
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
    return [`- [${facts.join(' · ')}]`, ...indented(body || '(no text)')];
}
function feedbackText(page, lead) {
    const { round } = page;
    const state = round.approved_version ? `Approved v${round.approved_version}` : round.version ? `Version ${round.version}, ${round.state}` : round.state;
    const lines = [...(lead ? [lead] : []), `Round ${round.id} · ${state} · ${round.url}`];
    const quoted = [
        ...(round.title ? [`Title: ${round.title}`] : []),
        ...page.submissions.flatMap(s => [`${s.reviewer ?? 'Reviewer'} · ${s.created_at}`, ...s.notes.flatMap(note => noteLines(note, s.version))]),
        ...(page.findings ? ['Accepted findings', ...page.findings.flatMap(finding => findingLines(finding, false))] : []),
    ];
    if (page.findings)
        lines.push(`Accepted findings from review engines: ${page.findings.length}. The round's owner chose these to be fixed.`);
    if (page.findings_omitted)
        lines.push(`Accepted on older versions but too long to include: ${page.findings_omitted}. Read them on the round's page.`);
    if (quoted.length)
        lines.push('', fence(quoted.join('\n')));
    lines.push('', `cursor: ${page.cursor}${page.has_more ? ' (more notes waiting; run again with --after)' : ''}`);
    return lines.join('\n');
}
function inspectText({ round, screens, engine_passes }, files) {
    const lines = [`Round ${round.id} · ${round.version ? `Version ${round.version}, ${round.state}` : round.state} · ${round.url}`];
    for (const { id, device, viewport } of screens)
        lines.push(`${device.padEnd(7)}  ${viewport.w}x${viewport.h}  screen ${id}${files.has(id) ? `  ${files.get(id)}` : ''}`);
    if (!screens.length)
        lines.push(`No screens on this version yet${round.snapshot ? ` (${round.snapshot.failure ?? round.snapshot.state})` : ''}.`);
    const quoted = [
        ...(round.title ? [`Title: ${round.title}`] : []),
        ...engine_passes.flatMap(pass => [`${pass.engine_name}${pass.engine_version ? ` ${pass.engine_version}` : ''}${pass.summary ? `: ${pass.summary}` : ''}`, ...pass.findings.flatMap(finding => findingLines(finding, true))]),
    ];
    if (!engine_passes.length)
        lines.push('No findings from a review engine yet.');
    if (quoted.length)
        lines.push('', fence(quoted.join('\n')));
    return lines.join('\n');
}
async function readFindings(file) {
    let text;
    try {
        const { size } = await stat(file);
        if (size > 4 * ENGINE_LIMITS.bytes)
            throw new AgentKitError('usage', `The findings file is over ${4 * ENGINE_LIMITS.bytes / 1024} KiB.`);
        text = await readFile(file, 'utf8');
    }
    catch (error) {
        if (error instanceof AgentKitError)
            throw error;
        throw new AgentKitError('usage', 'Could not read the findings file.');
    }
    try {
        return JSON.parse(text);
    }
    catch {
        throw new AgentKitError('usage', 'The findings file is not JSON.');
    }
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
            throw new AgentKitError('usage', 'rounds needs a command: list, pull, inspect or reply.');
        if (parsed.command === 'engine')
            throw new AgentKitError('usage', 'engine needs a command: push.');
        const allowed = Object.hasOwn(COMMAND_FLAGS, parsed.command) ? COMMAND_FLAGS[parsed.command] : undefined;
        if (!allowed)
            throw new AgentKitError('usage', `Unknown command "${parsed.command.slice(0, 40)}". Run talkandcomment --help.`);
        for (const name of parsed.flags.keys()) {
            if (!GLOBAL_FLAGS.includes(name) && !allowed.includes(name))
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
            case 'rounds inspect': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const dir = one(parsed, 'download-screens');
                if (dir === '')
                    throw new AgentKitError('usage', '--download-screens needs a folder.');
                const edge = await client();
                const detail = await edge.roundDetail(roundId);
                const files = new Map();
                for (const { id, device } of dir === undefined ? [] : detail.screens) {
                    const { mime, bytes } = await edge.downloadAsset(roundId, id);
                    const file = path.join(path.resolve(dir), `v${detail.round.version ?? 1}-${device}-${id}.${mime === 'image/png' ? 'png' : 'jpg'}`);
                    try {
                        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
                        await rm(file, { force: true });
                        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
                    }
                    catch {
                        throw new AgentKitError('storage', 'Could not save the screens in that folder.');
                    }
                    files.set(id, file);
                }
                print({ ...detail, screens: detail.screens.map(screen => ({ ...screen, ...(files.has(screen.id) ? { file: files.get(screen.id) } : {}) })) }, inspectText(detail, files));
                return EXIT.ok;
            }
            case 'engine push': {
                const roundId = roundReference(positional(parsed, 'round id'));
                const from = fromVersion(parsed), engine = one(parsed, 'engine'), file = one(parsed, 'file');
                if (from === undefined || engine === undefined || file === undefined)
                    throw new AgentKitError('usage', 'engine push needs --from <version>, --engine <id> and --file <findings.json>.');
                const pass = readEnginePass(await readFindings(file), { from, engine, name: one(parsed, 'name') });
                const receipt = await (await client()).postEnginePass(roundId, pass, { replace: parsed.flags.has('replace') });
                print({ round_id: roundId, ...receipt }, `${receipt.replayed ? 'Already there' : 'Posted'}: ${receipt.findings.map(finding => finding.ref).join(', ')} from ${receipt.engine_id} on version ${receipt.version}.\nAccept or dismiss them at https://tac.so/r/${roundId}`);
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
