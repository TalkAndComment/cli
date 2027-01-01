import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { sleepFor } from './edge-client.js';
import { AgentKitError, asAgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { ROUND_ID } from './url-policy.js';
export const WATCH = { intervalMs: 15_000, minIntervalMs: 5_000, maxIntervalMs: 300_000, maxRetryAfterMs: 60 * 60_000 };
export const LISTED_ROUNDS = 100;
const MAX_PAGES = 200;
const MAX_STATE_BYTES = 512 * 1024;
const MAX_WATERMARKS = 500;
const KILL_AFTER_MS = 5_000;
const PASSING = ['unavailable', 'network', 'timeout'];
const STATES = ['preparing', 'open', 'approved', 'closed'];
const FORBIDDEN_WATERMARK_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export function parseWatermarks(value, what = 'watermarks') {
    if (!isRecord(value))
        throw new AgentKitError('usage', `${what} must be an object keyed by round id.`);
    const entries = Object.entries(value);
    if (entries.length > MAX_WATERMARKS)
        throw new AgentKitError('usage', `${what} has too many entries (max ${MAX_WATERMARKS}).`);
    const out = Object.create(null);
    for (const [id, raw] of entries) {
        if (FORBIDDEN_WATERMARK_KEYS.has(id) || !ROUND_ID.test(id))
            throw new AgentKitError('usage', `${what} key "${id.slice(0, 40)}" is not a round id.`);
        if (!isRecord(raw))
            throw new AgentKitError('usage', `${what}.${id} must be an object.`);
        const { cursor, version, approved_version, state } = raw;
        if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) {
            throw new AgentKitError('usage', `${what}.${id}.cursor must be a non-negative integer.`);
        }
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
            throw new AgentKitError('usage', `${what}.${id}.version must be an integer >= 1.`);
        }
        if (approved_version !== null && approved_version !== undefined && (typeof approved_version !== 'number' || !Number.isSafeInteger(approved_version) || approved_version < 1)) {
            throw new AgentKitError('usage', `${what}.${id}.approved_version must be an integer >= 1 or null.`);
        }
        const foundState = STATES.find(s => s === state);
        if (!foundState)
            throw new AgentKitError('usage', `${what}.${id}.state must be one of ${STATES.join(', ')}.`);
        out[id] = { cursor, version, approved_version: approved_version ?? null, state: foundState };
    }
    return out;
}
function checkPrivateStateStats(stats, file, label, maxBytes, platform) {
    if (stats.isSymbolicLink() || !stats.isFile() || stats.size > BigInt(maxBytes)) {
        throw new AgentKitError('usage', `${label} ${file} must be a regular file under ${maxBytes / 1024} KiB.`);
    }
    if (platform !== 'win32' && (Number(stats.mode) & 0o077) !== 0) {
        throw new AgentKitError('usage', `${label} ${file} can be read by other users.`);
    }
}
export async function readPrivateStateText(file, { label, maxBytes, platform = process.platform }) {
    const resolved = path.resolve(file);
    let named;
    try {
        named = await lstat(resolved, { bigint: true });
    }
    catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return undefined;
        throw new AgentKitError('usage', `Could not read ${label.toLowerCase()} ${file}.`);
    }
    checkPrivateStateStats(named, file, label, maxBytes, platform);
    let handle;
    try {
        handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    }
    catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return undefined;
        if (code === 'ELOOP')
            throw new AgentKitError('usage', `${label} ${file} must be a regular file under ${maxBytes / 1024} KiB.`);
        throw new AgentKitError('usage', `Could not read ${label.toLowerCase()} ${file}.`);
    }
    try {
        const opened = await handle.stat({ bigint: true });
        checkPrivateStateStats(opened, file, label, maxBytes, platform);
        const same = opened.ino === named.ino && (platform === 'win32' || opened.dev === named.dev);
        const size = Number(opened.size);
        const bytes = new Uint8Array(size + 1);
        let read = 0;
        while (same && read < bytes.length) {
            const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
            if (!bytesRead)
                break;
            read += bytesRead;
        }
        if (!same || read !== size) {
            throw new AgentKitError('usage', `${label} ${file} changed while it was read. Try again.`);
        }
        return Buffer.from(bytes.buffer, bytes.byteOffset, size).toString('utf8');
    }
    finally {
        await handle.close();
    }
}
export async function readWatchState(file, collection, platform = process.platform) {
    const text = await readPrivateStateText(file, { label: 'Watch state file', maxBytes: MAX_STATE_BYTES, platform });
    if (text === undefined)
        return undefined;
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        throw new AgentKitError('usage', `Watch state file ${file} is not valid JSON.`);
    }
    if (!isRecord(raw))
        throw new AgentKitError('usage', `Watch state file ${file} must be a JSON object.`);
    if (raw.collection !== undefined && raw.collection !== collection) {
        throw new AgentKitError('usage', `Watch state file ${file} is for collection ${String(raw.collection)}, not ${collection}.`);
    }
    const newest = typeof raw.newest === 'string' && raw.newest.length <= 64 ? raw.newest : null;
    return {
        collection,
        newest,
        watermarks: raw.watermarks === undefined ? {} : parseWatermarks(raw.watermarks, 'watermarks'),
    };
}
export async function writeWatchState(file, state) {
    const resolved = path.resolve(file);
    const directory = path.dirname(resolved);
    const temporary = path.join(directory, `.${randomBytes(6).toString('hex')}.tmp`);
    try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const handle = await open(temporary, 'wx', 0o600);
        try {
            await handle.writeFile(`${JSON.stringify({ version: 1, ...state }, null, 2)}\n`);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        await chmod(temporary, 0o600);
        await rename(temporary, resolved);
    }
    catch {
        await rm(temporary, { force: true });
        throw new AgentKitError('storage', `Could not write watch state file ${file}.`);
    }
}
function watermark({ cursor, version, approved_version, status }) {
    if (cursor === undefined || version === null)
        throw new AgentKitError('bad_response', 'This tac.so can’t be watched by collection yet. Use talkandcomment wait <round>.');
    return { cursor, version, approved_version, state: approved_version !== null ? 'approved' : status === 'closed' ? 'closed' : status === 'complete' ? 'open' : 'preparing' };
}
export async function watchCollection(edge, collection, { intervalMs, once = false, timeoutMs, now: clock = Date.now, signal, sleep = sleepFor, watermarks: initialMarks, newest: initialNewest, budget }, on) {
    const marks = new Map(initialMarks ? Object.entries(initialMarks) : []), left = new Set();
    const resumed = initialMarks !== undefined;
    let full = false, newest = initialNewest ?? null, readyFired = false, failures = 0, told = false;
    const snapshot = () => ({ collection, newest, watermarks: Object.fromEntries(marks) });
    async function read(id, since) {
        let page;
        try {
            page = await edge.pull(id, since.cursor, signal, { maxPages: MAX_PAGES, ...(budget ? { budget } : {}) });
        }
        catch (error) {
            if (asAgentKitError(error).code === 'not_found') {
                marks.delete(id);
                return;
            }
            throw error;
        }
        const { version = since.version, approved_version = null, state } = page.round;
        const reasons = [
            ...(page.submissions.length ? ['notes'] : []),
            ...(version !== since.version ? ['version'] : []),
            ...(approved_version !== null && approved_version !== since.approved_version ? ['approved'] : []),
        ];
        const nextState = state !== 'approved' && page.writes_closed ? 'closed' : state;
        if (reasons.length) {
            told = true;
            await on.change({ reasons, since, page });
        }
        if (signal?.aborted)
            return;
        marks.set(id, { cursor: page.cursor, version, approved_version, state: nextState });
    }
    async function look(listed) {
        const first = !readyFired && !resumed;
        const previousNewest = newest;
        let nextNewest = newest ?? '';
        for (const { created_at } of listed)
            if (created_at !== null && created_at > nextNewest)
                nextNewest = created_at;
        if (!full && listed.length >= LISTED_ROUNDS) {
            full = true;
            on.full();
        }
        for (const round of listed) {
            const now = watermark(round);
            let since = marks.get(round.id);
            if (!since) {
                const fresh = !first && (!full || (round.created_at ?? '') >= (previousNewest ?? ''));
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
        if (!full) {
            const present = new Set(listed.map(round => round.id));
            for (const id of marks.keys())
                if (!present.has(id))
                    marks.delete(id);
        }
        newest = nextNewest;
        if (!readyFired) {
            readyFired = true;
            await on.ready(listed.filter(({ status }) => status !== 'closed').length, snapshot());
        }
        else {
            await on.settled?.(snapshot());
        }
    }
    const deadline = timeoutMs === undefined ? Infinity : clock() + timeoutMs;
    for (;;) {
        let waitMs = intervalMs;
        let lastFailure;
        try {
            await look(await edge.rounds(collection, signal));
            failures = 0;
            if (once && told)
                return snapshot();
        }
        catch (error) {
            if (signal?.aborted)
                return snapshot();
            const failure = asAgentKitError(error);
            if (!PASSING.includes(failure.code))
                throw failure;
            lastFailure = failure;
            waitMs = Math.max(Math.min(intervalMs * 2 ** failures++, WATCH.maxIntervalMs), Math.min((failure.retryAfter ?? 0) * 1000, WATCH.maxRetryAfterMs));
            on.trouble(failure, waitMs);
        }
        if (signal?.aborted)
            return snapshot();
        const remaining = deadline - clock();
        if (remaining <= 0) {
            if (lastFailure && !readyFired)
                throw lastFailure;
            return snapshot();
        }
        try {
            await sleep(Math.min(waitMs, remaining), signal);
        }
        catch (error) {
            if (!signal?.aborted)
                throw error;
        }
        if (signal?.aborted)
            return snapshot();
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
