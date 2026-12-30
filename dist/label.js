import { AgentKitError } from './errors.js';
import { runningAgent } from './queue.js';
import { redact } from './redact.js';
const LABEL = /^[\x21-\x7e](?:[\x20-\x7e]{0,46}[\x21-\x7e])?$/;
const NAMES = { omp: 'OMP', 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex', antigravity: 'Antigravity', other: 'Agent Kit' };
const MCP_CLIENT_NAMES = {
    'claude-code': 'Claude Code',
    claude: 'Claude Code',
    cursor: 'Cursor',
    codex: 'Codex',
    omp: 'OMP',
    antigravity: 'Antigravity',
};
const sanitize = (raw) => raw.replace(/[^\x20-\x7e]+/g, '').trim().slice(0, 48).trimEnd();
export function assertLabel(value) {
    if (!LABEL.test(value) || redact(value) !== value)
        throw new AgentKitError('usage', 'A label is 1 to 48 printable ASCII characters, like "Claude Code on laptop".');
    return value;
}
export function agentLabel(env, flag, clientName) {
    if (flag !== undefined)
        return assertLabel(flag.trim());
    const kept = (env.TAC_AGENT_LABEL ?? '').replace(/[^\x20-\x7e]+/g, '').trim().slice(0, 48).trimEnd();
    if (LABEL.test(kept) && redact(kept) === kept)
        return kept;
    const detected = runningAgent(env);
    if (detected)
        return NAMES[detected];
    if (clientName !== undefined) {
        const clean = sanitize(clientName);
        const mapped = Object.hasOwn(MCP_CLIENT_NAMES, clean.toLowerCase()) ? MCP_CLIENT_NAMES[clean.toLowerCase()] : clean;
        if (LABEL.test(mapped) && redact(mapped) === mapped)
            return mapped;
    }
    return NAMES.other;
}
