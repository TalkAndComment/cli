import { spawn } from 'node:child_process';
import { sleepFor } from './edge-client.js';
import { AgentKitError, asAgentKitError } from './errors.js';
export const WATCH = { intervalMs: 15_000, minIntervalMs: 5_000, maxIntervalMs: 300_000, maxRetryAfterMs: 60 * 60_000 };
export const LISTED_ROUNDS = 100;
const MAX_PAGES = 200;
const KILL_AFTER_MS = 5_000;
const PASSING = ['unavailable', 'network', 'timeout'];
function watermark({ cursor, version, approved_version, status }) {
    if (cursor === undefined || version === null)
        throw new AgentKitError('bad_response', 'This tac.so can’t be watched by collection yet. Use talkandcomment wait <round>.');
    return { cursor, version, approved_version, state: approved_version !== null ? 'approved' : status === 'closed' ? 'closed' : status === 'complete' ? 'open' : 'preparing' };
}
export async function watchCollection(edge, collection, { intervalMs, once = false, signal, sleep = sleepFor }, on) {
    const marks = new Map(), left = new Set();
    let full = false, newest = null, failures = 0, told = false;
    async function read(id, since) {
        let page;
        try {
            page = await edge.pull(id, since.cursor, signal, { maxPages: MAX_PAGES });
        }
        catch (error) {
            if (asAgentKitError(error).code === 'not_found')
                return;
            throw error;
        }
        const { version = since.version, approved_version = null, state } = page.round;
        const reasons = [
            ...(page.submissions.length ? ['notes'] : []),
            ...(version !== since.version ? ['version'] : []),
            ...(approved_version !== null && approved_version !== since.approved_version ? ['approved'] : []),
        ];
        marks.set(id, { cursor: page.cursor, version, approved_version, state: state !== 'approved' && page.writes_closed ? 'closed' : state });
        if (!reasons.length)
            return;
        told = true;
        await on.change({ reasons, since, page });
    }
    async function look(listed) {
        const first = newest === null;
        if (first)
            newest = listed.reduce((latest, { created_at }) => (created_at !== null && created_at > latest ? created_at : latest), '');
        if (!full && listed.length >= LISTED_ROUNDS) {
            full = true;
            on.full();
        }
        for (const round of listed) {
            const now = watermark(round);
            let since = marks.get(round.id);
            if (!since) {
                const fresh = !first && (!full || (round.created_at ?? '') >= newest);
                since = fresh ? { ...now, cursor: 0, approved_version: null, state: 'preparing' } : now;
            }
            left.delete(round.id);
            const moved = now.cursor > since.cursor || now.version !== since.version || now.approved_version !== since.approved_version;
            marks.set(round.id, moved ? since : { ...since, state: now.state });
            if (moved)
                await read(round.id, since);
            if (signal?.aborted)
                return;
        }
        if (full)
            for (const [id, since] of marks) {
                if (since.state === 'closed' || since.state === 'approved' || left.has(id) || listed.some(round => round.id === id))
                    continue;
                await read(id, since);
                left.add(id);
                if (signal?.aborted)
                    return;
            }
        if (first)
            on.ready(listed.filter(({ status }) => status !== 'closed').length);
    }
    for (;;) {
        let waitMs = intervalMs;
        try {
            await look(await edge.rounds(collection, signal));
            failures = 0;
            if (once && told)
                return;
        }
        catch (error) {
            if (signal?.aborted)
                return;
            const failure = asAgentKitError(error);
            if (!PASSING.includes(failure.code))
                throw failure;
            waitMs = Math.max(Math.min(intervalMs * 2 ** failures++, WATCH.maxIntervalMs), Math.min((failure.retryAfter ?? 0) * 1000, WATCH.maxRetryAfterMs));
            on.trouble(failure, waitMs);
        }
        if (signal?.aborted)
            return;
        try {
            await sleep(waitMs, signal);
        }
        catch (error) {
            if (!signal?.aborted)
                throw error;
        }
        if (signal?.aborted)
            return;
    }
}
export function runCommand(command, input, facts, { signal, quiet = false } = {}) {
    return new Promise((resolve, reject) => {
        const grouped = process.platform !== 'win32';
        const child = spawn(command, { shell: true, detached: grouped, stdio: ['pipe', quiet ? 2 : 1, 2], env: { ...process.env, ...facts } });
        const send = (name) => {
            try {
                return grouped && child.pid ? process.kill(-child.pid, name) : child.kill(name);
            }
            catch {
                return false;
            }
        };
        let killAt = Infinity, force;
        const stop = () => {
            killAt = Date.now() + KILL_AFTER_MS;
            send('SIGTERM');
            force = setTimeout(() => send('SIGKILL'), KILL_AFTER_MS);
        };
        const settle = (code) => {
            if (killAt !== Infinity && grouped && Date.now() < killAt + 1_000 && send(0))
                setTimeout(settle, 50, code);
            else {
                over();
                resolve(code);
            }
        };
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted)
            stop();
        const over = () => {
            clearTimeout(force);
            signal?.removeEventListener('abort', stop);
        };
        child.once('error', () => {
            over();
            reject(new AgentKitError('usage', 'Could not run the --exec command.'));
        });
        child.once('exit', code => settle(code ?? 1));
        child.stdin.on('error', () => { });
        child.stdin.end(input);
    });
}
