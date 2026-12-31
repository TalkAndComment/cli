import { AgentKitError } from './errors.js';
import { HOOK_CLIENTS, parseHookMode } from './hooks.js';
import { assertCollection } from './url-policy.js';
export const MCP_CLIENTS = ['claude', 'cursor', 'codex', 'omp', 'antigravity', 'vscode', 'windsurf', 'json'];
export function invokedBin(started, script) {
    const name = started?.split(/[\\/]/).at(-1)?.replace(/\.\w+$/, '');
    if (name === 'tacso' || name === 'talkandcomment')
        return name;
    const folders = script?.split(/[\\/]/) ?? [], modules = folders.lastIndexOf('node_modules');
    return modules !== -1 && folders[modules + 1] === '@talkandcomment' && folders[modules + 2] === 'cli' ? 'talkandcomment' : 'tacso';
}
const KIT_PHRASES = [
    'Run talkandcomment login, or set TAC_API_KEY',
    'Run talkandcomment logout, then login again.',
    'Saved by talkandcomment login.',
    'talkandcomment queue join (or https://tac.so/queue)',
    'talkandcomment rounds inspect lists the ones it has.',
    'Use talkandcomment wait <round>.',
    'Update @talkandcomment/cli.',
];
export const kitText = (bin, text) => bin === 'talkandcomment' ? text : KIT_PHRASES.reduce((out, phrase) => out.replaceAll(phrase, phrase.replace(/@talkandcomment\/cli|talkandcomment/, bin)), text);
export function launchFor(node, script) {
    if (/[\\/]_npx[\\/]/.test(script)) {
        throw new AgentKitError('usage', 'This copy runs from the npx cache, which npm deletes. Run npm install -g tacso, then tacso setup.');
    }
    return { command: node, args: [script, 'mcp'] };
}
const shellQuote = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
function codeSpan(text) {
    const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), match => match[0].length));
    const fence = '`'.repeat(longest + 1);
    const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim().length > 0) ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
}
const jsonConfig = (launch, bin) => JSON.stringify({ mcpServers: { [bin]: launch } }, null, 2);
export function setupNote(client) {
    switch (client) {
        case 'cursor':
            return '# Cursor: add to ~/.cursor/mcp.json, or .cursor/mcp.json in one project.';
        case 'omp':
            return '# OMP: add to ~/.omp/agent/mcp.json, or .omp/mcp.json in one project.';
        case 'windsurf':
            return '# Windsurf: add to ~/.codeium/windsurf/mcp_config.json.';
        case 'vscode':
            return '# VS Code: add to .vscode/mcp.json.';
        default:
            return undefined;
    }
}
export function setupText(client, launch, raw = false, bin = 'tacso') {
    const line = [launch.command, ...launch.args].map(shellQuote).join(' ');
    const prefix = (note, cmd) => (raw ? cmd : `${note}\n${cmd}`);
    switch (client) {
        case 'claude':
            return prefix('# Claude Code: run this once.', `claude mcp add --scope user ${bin} -- ${line}`);
        case 'codex':
            return prefix('# Codex: run this once.', `codex mcp add ${bin} -- ${line}`);
        case 'antigravity':
            return prefix('# Antigravity: run this once.', `agy mcp add ${bin} ${line}`);
        case 'cursor':
        case 'omp':
        case 'windsurf':
        case 'json':
            return jsonConfig(launch, bin);
        case 'vscode':
            return JSON.stringify({ servers: { [bin]: launch } }, null, 2);
    }
}
export function asHookClient(client) {
    const found = HOOK_CLIENTS.find(name => name === client);
    if (!found) {
        throw new AgentKitError('usage', `--hooks is supported for: ${HOOK_CLIENTS.join(', ')}.`);
    }
    return found;
}
function hookCommandArgs(launch, subArgs) {
    const script = launch.args[0];
    return script ? [launch.command, script, ...subArgs] : [launch.command, ...subArgs];
}
function hookCommandLine(launch, subArgs) {
    return hookCommandArgs(launch, subArgs).map(shellQuote).join(' ');
}
function stopArgs(client, mode, collection, diffGit = false) {
    const args = ['hook', 'stop', '--mode', mode];
    if (collection !== undefined)
        args.push('--collection', collection);
    if (diffGit)
        args.push('--diff-git');
    args.push('--client', client);
    return args;
}
function inboxArgs(collection) {
    return collection === undefined ? ['hook', 'inbox'] : ['hook', 'inbox', '--collection', collection];
}
export function setupHooksNote(client) {
    switch (client) {
        case 'claude':
            return '# Claude Code: merge into ~/.claude/settings.json or .claude/settings.json.';
        case 'cursor':
            return '# Cursor: save to .cursor/hooks.json (or ~/.cursor/hooks.json).';
        case 'codex':
            return '# Codex: add to ~/.codex/config.toml.';
        case 'omp':
            return '# OMP: save to ~/.omp/agent/extensions/tac-hooks.ts (or .omp/extensions/tac-hooks.ts).';
        case 'antigravity':
            return '# Antigravity: save to .agents/rules/tac-visual-gate.md (or ~/.gemini/rules/tac-visual-gate.md).';
    }
}
export function setupHooksConfig(client, launch, { mode, collection, bin = 'tacso' }) {
    const checkedMode = parseHookMode(mode);
    const checkedCollection = collection === undefined ? undefined : assertCollection(collection);
    if (checkedMode === 'auto-watch' && checkedCollection === undefined) {
        throw new AgentKitError('usage', '--mode auto-watch requires --collection <slug>.');
    }
    const markLine = hookCommandLine(launch, ['hook', 'mark']);
    const stopLine = hookCommandLine(launch, stopArgs(client, checkedMode, checkedCollection));
    const inboxLine = hookCommandLine(launch, inboxArgs(checkedCollection));
    switch (client) {
        case 'claude':
            return {
                hooks: {
                    PostToolUse: [
                        {
                            matcher: 'Edit|Write|MultiEdit',
                            hooks: [{ type: 'command', command: markLine }],
                        },
                    ],
                    Stop: [
                        {
                            hooks: [{ type: 'command', command: stopLine }],
                        },
                    ],
                    SessionStart: [
                        {
                            hooks: [{ type: 'command', command: inboxLine }],
                        },
                    ],
                },
            };
        case 'cursor':
            return {
                version: 1,
                hooks: {
                    afterFileEdit: [{ command: markLine }],
                    stop: [{ command: stopLine }],
                    sessionStart: [{ command: inboxLine }],
                },
            };
        case 'codex': {
            const notifyArgs = hookCommandArgs(launch, stopArgs('codex', checkedMode, checkedCollection, true));
            return `notify = ${JSON.stringify(notifyArgs)}`;
        }
        case 'omp': {
            const script = launch.args[0] ?? bin;
            const nodeLiteral = JSON.stringify(launch.command);
            const scriptLiteral = JSON.stringify(script);
            const stopExtra = JSON.stringify(stopArgs('omp', checkedMode, checkedCollection));
            const inboxExtra = JSON.stringify(inboxArgs(checkedCollection));
            return [
                `import { spawnSync } from 'node:child_process';`,
                ``,
                `const NODE = ${nodeLiteral};`,
                `const CLI = ${scriptLiteral};`,
                `const runHook = (args: string[], input?: string) =>`,
                `  spawnSync(NODE, [CLI, ...args], { input, encoding: 'utf8' });`,
                ``,
                `export default function tacHooks(pi: { on: (event: string, fn: (ev: Record<string, unknown>) => unknown) => void }) {`,
                `  pi.on('session_start', () => {`,
                `    const out = runHook(${inboxExtra}).stdout?.trim();`,
                `    if (out) return { additionalContext: out };`,
                `  });`,
                `  pi.on('tool_result', ev => {`,
                `    const input = ev.input ?? ev.tool_input;`,
                `    if (input) runHook(['hook', 'mark'], JSON.stringify({ tool_input: input }));`,
                `  });`,
                `  pi.on('agent_end', () => {`,
                `    const out = runHook(${stopExtra}).stdout?.trim();`,
                `    if (out) return { systemMessage: out };`,
                `  });`,
                `}`,
            ].join('\n');
        }
        case 'antigravity': {
            const diffStop = hookCommandLine(launch, stopArgs('antigravity', checkedMode, checkedCollection, true));
            const lines = [
                `# tac.so Ambient Visual Approval Gate`,
                ``,
                `- At session start, surface any waiting owner feedback by running:`,
                `  ${codeSpan(inboxLine)}`,
                `- Before closing a turn that modified UI files (web or Apple Views/Screens/Components), run:`,
                `  ${codeSpan(diffStop)}`,
                `- When prompted, offer the user a tac.so walkthrough (\`tac_publish_walkthrough\`) or screenshot (\`${bin} screenshot <file>\`). Never upload screenshots automatically without user approval.`,
                `- Hooks are automatically skipped when \`CI\` or \`TAC_NO_HOOKS=1\` is set.`,
            ];
            return lines.join('\n');
        }
    }
}
export function setupHooksText(client, launch, options) {
    const config = setupHooksConfig(client, launch, options);
    if (typeof config === 'string') {
        if (!options.raw && client === 'codex') {
            return `${setupHooksNote(client)}\n${config}`;
        }
        return config;
    }
    return JSON.stringify(config, null, 2);
}
