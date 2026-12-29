import { AgentKitError } from './errors.js';
import { runningAgent } from './queue.js';
import { redact } from './redact.js';
const LABEL = /^[\x21-\x7e](?:[\x20-\x7e]{0,46}[\x21-\x7e])?$/;
const NAMES = { omp: 'OMP', 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex', antigravity: 'Antigravity', other: 'Agent Kit' };
export function assertLabel(value) {
    if (!LABEL.test(value) || redact(value) !== value)
        throw new AgentKitError('usage', 'A label is 1 to 48 printable ASCII characters, like "Claude Code on laptop".');
    return value;
}
export function agentLabel(env, flag) {
    if (flag !== undefined)
        return assertLabel(flag.trim());
    const kept = (env.TAC_AGENT_LABEL ?? '').replace(/[^\x20-\x7e]+/g, '').trim().slice(0, 48).trimEnd();
    return LABEL.test(kept) && redact(kept) === kept ? kept : NAMES[runningAgent(env) ?? 'other'];
}
