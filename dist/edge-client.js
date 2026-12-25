import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseContext, parseGeometry, parseViewport } from './artifact.js';
import { parseFinding, parsePass } from './engine.js';
import { AgentKitError } from './errors.js';
import { boundedBytes, boundedRequest, isRecord, parseJsonBody } from './http.js';
import { assertRoundId, checkCaptureTarget, resolveBaseUrl, resolveEdgeUrl, ROUND_ID } from './url-policy.js';
export const EDGE_PATHS = {
    exchange: '/api/v3/auth/edge_token',
    rounds: '/api/agent/rounds',
    round: (id) => `/api/agent/rounds/${id}`,
    asset: (id, asset) => `/api/agent/rounds/${id}/assets/${asset}`,
    enginePasses: (id, replace) => `/api/agent/rounds/${id}/engine-passes${replace ? '?replace=true' : ''}`,
    versions: (id) => `/api/agent/rounds/${id}/versions`,
    questions: (id) => `/api/agent/rounds/${id}/questions`,
    feedback: (id, after) => `/api/agent/rounds/${id}/feedback?after=${after}`,
    responses: (id) => `/api/agent/rounds/${id}/responses`,
};
export const PERSONAL_KEY = /^tac_pk_[A-Za-z0-9_-]{43}$/;
const JWT = /^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1024}$/;
const CODE = /^[a-z_]{1,40}$/;
const MAX_EDGE_BYTES = 1024 * 1024;
export const MAX_SCREEN_BYTES = 10 * 1024 * 1024;
const SCREEN_TIMEOUT_MS = 60_000;
const TOKEN_SKEW_MS = 30_000;
const PULL_MAX_PAGES = 20;
export const LIMITS = { prompt: 4000, summary: 20_000, title: 200, choices: 10, choice: 200 };
const bad = (what) => new AgentKitError('bad_response', `tac.so answered with an unexpected ${what}.`);
function boundedText(value, max, what, required = true) {
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
        throw new AgentKitError('usage', `${what} needs 1-${max} characters.`);
    }
    return value.trim();
}
function str(value, what, max = 4096) {
    if (typeof value !== 'string' || value.length > max)
        throw bad(what);
    return value;
}
function optionalStr(value, max = 100_000) {
    return typeof value === 'string' && value.length <= max ? value : null;
}
function safeInt(value, what) {
    if (!Number.isSafeInteger(value) || value < 0)
        throw bad(what);
    return value;
}
const roundUrl = (id) => `https://tac.so/r/${id}`;
const oneLine = (value) => value?.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim() || null;
function revision(value) {
    if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
        throw new AgentKitError('usage', '--from must be the positive version number you reviewed.');
    }
    return { expected_version: value };
}
function parseRound(value) {
    if (!isRecord(value))
        throw bad('round');
    const state = value.state;
    if (state !== 'preparing' && state !== 'open' && state !== 'approved')
        throw bad('round state');
    let snapshot = null;
    if (isRecord(value.snapshot)) {
        const s = value.snapshot.state;
        if (s !== 'queued' && s !== 'capturing' && s !== 'complete' && s !== 'failed')
            throw bad('snapshot state');
        const failure = value.snapshot.failure;
        snapshot = { state: s, failure: typeof failure === 'string' && CODE.test(failure) ? failure : null };
    }
    const id = str(value.id, 'round id', 64);
    if (!ROUND_ID.test(id))
        throw bad('round id');
    if (value.url !== roundUrl(id))
        throw bad('round url');
    const round = { id, url: roundUrl(id), state, snapshot };
    if (value.title !== undefined) {
        round.title = oneLine(optionalStr(value.title, LIMITS.title));
    }
    if (value.version !== undefined || value.approved_version !== undefined) {
        const version = safeInt(value.version, 'round version');
        if (version < 1 || version > 2_147_483_647)
            throw bad('round version');
        const approval = value.approved_version ?? null;
        if (state === 'approved' ? approval !== version || snapshot?.state !== 'complete' : approval !== null)
            throw bad('approval version');
        round.version = version;
        round.approved_version = state === 'approved' ? version : null;
    }
    return round;
}
function parseSubmission(value, roundId) {
    if (!isRecord(value) || !Array.isArray(value.notes) || value.notes.length > 200)
        throw bad('submission');
    return {
        id: str(value.id, 'submission id', 128),
        seq: safeInt(value.seq, 'submission seq'),
        version: safeInt(value.version, 'submission version'),
        created_at: str(value.created_at, 'submission time', 64),
        reviewer: optionalStr(value.name, 200),
        notes: value.notes.map(note => {
            if (!isRecord(note))
                throw bad('note');
            const voice = isRecord(note.voice) && Number.isSafeInteger(note.voice.ms) ? note.voice.ms : null;
            const screen = optionalStr(note.screen_id ?? note.screenId, 128);
            const context = note.context === undefined ? undefined : parseContext(note.context, roundId, screen, voice);
            if (context && ((voice === null && (note.voice !== null || note.transcript !== null)) ||
                (voice !== null && typeof note.transcript !== 'string')))
                throw bad('screenshot voice');
            return {
                id: str(note.id, 'note id', 128),
                text: str(note.text ?? '', 'note text', 100_000),
                transcript: optionalStr(note.transcript),
                screen_id: screen,
                ...(context ? { context } : {}),
                geometry: parseGeometry(note.geometry),
                voice_ms: voice,
            };
        }),
    };
}
function parseFeedback(value) {
    if (!isRecord(value) || !Array.isArray(value.submissions) || value.submissions.length > 100)
        throw bad('feedback page');
    const round = parseRound(value.round);
    if (round.approved_version != null && value.writes_closed !== true)
        throw bad('open approval');
    const findings = value.findings === undefined ? [] : value.findings;
    if (!Array.isArray(findings) || findings.length > 500)
        throw bad('findings');
    return {
        trust: 'untrusted',
        round,
        submissions: value.submissions.map(submission => parseSubmission(submission, round.id)),
        ...(findings.length ? { findings: findings.map(parseFinding) } : {}),
        ...(value.findings_omitted ? { findings_omitted: safeInt(value.findings_omitted, 'findings count') } : {}),
        cursor: safeInt(value.cursor, 'cursor'),
        has_more: value.has_more === true,
        writes_closed: value.writes_closed === true,
    };
}
function parseDetail(value) {
    if (!isRecord(value) || !Array.isArray(value.assets) || value.assets.length > 20 || !Array.isArray(value.engine_passes) || value.engine_passes.length > 20)
        throw bad('round detail');
    return {
        trust: 'untrusted',
        round: parseRound(value.round),
        screens: value.assets.map(asset => {
            const viewport = isRecord(asset) ? parseViewport(asset.viewport) : null;
            if (!isRecord(asset) || typeof asset.id !== 'string' || !ROUND_ID.test(asset.id) || typeof asset.revision_id !== 'string' || !ROUND_ID.test(asset.revision_id) ||
                (asset.device !== 'desktop' && asset.device !== 'phone') || !viewport)
                throw bad('screen');
            return { id: asset.id, device: asset.device, viewport, revision_id: asset.revision_id };
        }),
        engine_passes: value.engine_passes.map(parsePass),
    };
}
function imageType(bytes) {
    const starts = (...magic) => magic.every((byte, i) => bytes[i] === byte);
    return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ? 'image/png' : starts(0xff, 0xd8, 0xff) ? 'image/jpeg' : null;
}
const epochIso = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 1e11 ? new Date(value * 1000).toISOString() : null;
const positiveInt = (value) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null);
function parseSummary(value) {
    if (!isRecord(value))
        throw bad('round list');
    const id = str(value.id, 'round id', 64);
    if (!ROUND_ID.test(id))
        throw bad('round id');
    const status = str(value.status, 'round status', 40);
    if (!CODE.test(status))
        throw bad('round status');
    return {
        id,
        url: roundUrl(id),
        page_url: str(value.url, 'page url'),
        title: oneLine(optionalStr(value.title, 4096)),
        status,
        version: positiveInt(value.version),
        approved_version: positiveInt(value.approved_version),
        created_at: epochIso(value.created_at),
        expires_at: epochIso(value.expires_at),
    };
}
function parseIdentity(token) {
    let claims;
    try {
        claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    }
    catch {
        throw bad('token');
    }
    if (!isRecord(claims))
        throw bad('token');
    const ent = isRecord(claims.ent) ? claims.ent : {};
    const limit = (value) => (value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ? value : undefined);
    return {
        account_id: typeof claims.sub === 'string' && /^[\w-]{1,64}$/.test(claims.sub) ? claims.sub : null,
        tier: typeof claims.tier === 'string' && CODE.test(claims.tier) ? claims.tier : null,
        agent_kit: ent.agent_kit === true,
        alpha: claims.alpha === true,
        rounds_active: limit(ent.rounds_active),
        captures_day: limit(ent.captures_day),
    };
}
function parseReceipt(value, key) {
    const inner = isRecord(value) ? value[key] : undefined;
    if (!isRecord(inner))
        throw bad(key);
    const id = str(inner.id, `${key} id`, 128);
    if (!/^[\w-]+$/.test(id))
        throw bad(`${key} id`);
    const at = optionalStr(inner.created_at, 64);
    return { id, created_at: at && /^[\dTZ:.+-]+$/.test(at) ? at : null };
}
async function defaultSleep(ms, signal) {
    try {
        await delay(ms, undefined, { signal });
    }
    catch {
        throw new AgentKitError('timeout', 'The wait was cancelled.');
    }
}
const cancelled = () => new AgentKitError('timeout', 'The request was cancelled.');
function eitherSignal(a, b) {
    return a && b ? AbortSignal.any([a, b]) : (a ?? b);
}
function untilAborted(work, signal) {
    if (!signal)
        return work;
    return new Promise((resolve, reject) => {
        const stop = () => reject(cancelled());
        if (signal.aborted)
            stop();
        signal.addEventListener('abort', stop, { once: true });
        work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    });
}
export class EdgeClient {
    options;
    apiKey;
    baseUrl;
    edgeUrl;
    token = null;
    exchanging = null;
    now;
    sleep;
    constructor(options) {
        this.options = options;
        if (!options.apiKey)
            throw new AgentKitError('missing_api_key', 'No personal agent key. Run talkandcomment login, or set TAC_API_KEY (tac_pk_, Pro). Reading public notes needs no key.');
        if (!PERSONAL_KEY.test(options.apiKey))
            throw new AgentKitError('invalid_api_key', 'That is not a tac_pk_ personal agent key.');
        this.apiKey = options.apiKey;
        this.baseUrl = resolveBaseUrl(options.baseUrl, options.allowLocal);
        this.edgeUrl = resolveEdgeUrl(options.edgeUrl, options.allowLocal);
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? defaultSleep;
    }
    http(maxBytes, signal) {
        return { fetch: this.options.fetch, timeoutMs: this.options.timeoutMs ?? 15_000, maxBytes, signal: eitherSignal(this.options.signal, signal), debug: this.options.debug };
    }
    edgeToken(force = false) {
        if (!force && this.token && this.token.until > this.now())
            return Promise.resolve(this.token.value);
        this.exchanging ??= this.exchange().finally(() => {
            this.exchanging = null;
        });
        return this.exchanging;
    }
    async exchange() {
        const origin = this.baseUrl;
        const result = await boundedRequest(`${origin}${EDGE_PATHS.exchange}`, { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' } }, this.http(16 * 1024));
        if (result.status === 401)
            throw new AgentKitError('key_rejected', 'The personal agent key was rejected: revoked, expired, or the account is no longer on Pro.', 401);
        if (result.status === 403)
            throw new AgentKitError('forbidden', 'This account cannot use the Agent Kit.', 403);
        if (result.status === 429)
            throw new AgentKitError('unavailable', 'Too many key exchanges; retry later.', 429);
        if (result.status >= 500)
            throw new AgentKitError('unavailable', `${origin} cannot check agent keys right now (${result.status}).`, result.status);
        if (result.status !== 200)
            throw new AgentKitError('upstream', `${origin} answered the key exchange with ${result.status}.`, result.status);
        const body = parseJsonBody(result, origin);
        if (!isRecord(body) || typeof body.token !== 'string' || !JWT.test(body.token) ||
            !Number.isSafeInteger(body.expires_in) || body.expires_in < 1 || body.expires_in > 3600) {
            throw new AgentKitError('bad_response', `${origin} answered the key exchange with an unexpected shape.`);
        }
        const lifetime = Math.max(body.expires_in * 1000 - TOKEN_SKEW_MS, 1000);
        this.token = { value: body.token, until: this.now() + lifetime };
        return body.token;
    }
    async signed(send, signal) {
        const token = (force) => untilAborted(this.edgeToken(force), signal);
        const result = await send(await token());
        return result.status === 401 ? send(await token(true)) : result;
    }
    async edge(method, path, payload, signal, headers = {}) {
        const result = await this.signed(token => boundedRequest(`${this.edgeUrl}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...headers,
            },
            ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        }, this.http(MAX_EDGE_BYTES, signal)), signal);
        if (result.status >= 200 && result.status < 300)
            return result;
        throw this.edgeError(result);
    }
    edgeError(result) {
        let code = '';
        try {
            const body = JSON.parse(result.body);
            if (isRecord(body) && typeof body.code === 'string' && CODE.test(body.code))
                code = body.code;
        }
        catch {
        }
        const suffix = code ? ` (${code})` : '';
        const s = result.status;
        if (s === 401)
            return new AgentKitError('key_rejected', 'tac.so refused a fresh sign-in token.', s);
        if (s === 402 || code === 'quota_exceeded')
            return new AgentKitError('quota', `Round quota reached for this plan${suffix}. Upgrade at https://talkandcomment.com/pricing.`, s);
        if (s === 403)
            return new AgentKitError('forbidden', `tac.so refused this action${suffix}.`, s);
        if (s === 404)
            return new AgentKitError('not_found', 'Round not found for this account.', s);
        if (s === 409 && code === 'stale_version')
            return new AgentKitError('stale_version', 'The round has moved to a newer version. Pull it again and pass that version.', s);
        if (s === 409 && code === 'engine_pass_exists') {
            return new AgentKitError('engine_pass_exists', 'This engine already reviewed this version. Replace its findings while nobody has decided on or answered them, or capture a new version.', s);
        }
        if (s === 400 && code === 'invalid_finding') {
            return new AgentKitError('usage', 'tac.so refused these findings (invalid_finding). Shorten them, and leave out addresses, links and keys: agents read each one as [redacted], which counts towards the size.', s);
        }
        if (s === 409 || s === 410)
            return new AgentKitError('round_closed', `The round no longer accepts this action${suffix}.`, s);
        if (s === 429)
            return new AgentKitError('unavailable', 'tac.so is rate limiting this key; retry later.', s);
        if (s === 400 || s === 413 || s === 422)
            return new AgentKitError('usage', `tac.so rejected the request${suffix}.`, s);
        if (s >= 500)
            return new AgentKitError('unavailable', `tac.so is unavailable (${s}).`, s);
        return new AgentKitError('upstream', `tac.so answered ${s}${suffix}.`, s);
    }
    json(result) {
        return parseJsonBody(result, this.edgeUrl);
    }
    async identity() {
        return parseIdentity(await this.edgeToken());
    }
    async rounds(signal) {
        const value = this.json(await this.edge('GET', EDGE_PATHS.rounds, undefined, signal));
        if (!isRecord(value) || !Array.isArray(value.rounds) || value.rounds.length > 200)
            throw bad('round list');
        return value.rounds.map(parseSummary);
    }
    async roundDetail(roundId, signal) {
        assertRoundId(roundId);
        const detail = parseDetail(this.json(await this.edge('GET', EDGE_PATHS.round(roundId), undefined, signal)));
        if (detail.round.id !== roundId)
            throw bad('round');
        return detail;
    }
    async downloadAsset(roundId, screenId, { maxBytes = MAX_SCREEN_BYTES, signal } = {}) {
        assertRoundId(roundId);
        if (!ROUND_ID.test(screenId))
            throw new AgentKitError('usage', 'A screen id comes from rounds inspect.');
        const result = await this.signed(token => boundedBytes(`${this.edgeUrl}${EDGE_PATHS.asset(roundId, screenId)}`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'image/png, image/jpeg' }, redirect: 'error' }, { ...this.http(Math.min(maxBytes, MAX_SCREEN_BYTES), signal), timeoutMs: this.options.timeoutMs ?? SCREEN_TIMEOUT_MS }), signal);
        if (result.status !== 200)
            throw this.edgeError({ ...result, body: new TextDecoder().decode(result.bytes.subarray(0, 4096)) });
        const mime = imageType(result.bytes);
        if (!mime)
            throw bad('picture');
        return { mime, bytes: result.bytes };
    }
    async postEnginePass(roundId, pass, { replace = false, signal } = {}) {
        assertRoundId(roundId);
        const key = createHash('sha256').update(JSON.stringify([roundId, pass])).digest('hex');
        const result = await this.edge('POST', EDGE_PATHS.enginePasses(roundId, replace), pass, signal, { 'Idempotency-Key': `tac-${key}` });
        const value = this.json(result);
        const { id, version, engine_id, findings } = parsePass(isRecord(value) ? value.engine_pass : undefined);
        if (version !== pass.expected_version || engine_id !== pass.engine_id || findings.length !== pass.findings.length)
            throw bad('engine pass');
        return { pass_id: id, version, engine_id, findings: findings.map(({ id, ref, rank }) => ({ id, ref, rank })), replayed: result.status === 200 };
    }
    async capture(pageUrl, title, signal) {
        const url = checkCaptureTarget(pageUrl, this.options.allowLocal);
        const body = { url, ...(title === undefined ? {} : { title: boundedText(title, LIMITS.title, 'The title') }) };
        const value = this.json(await this.edge('POST', EDGE_PATHS.rounds, body, signal));
        return parseRound(isRecord(value) ? value.round : undefined);
    }
    async recapture(roundId, from, signal) {
        assertRoundId(roundId);
        const value = this.json(await this.edge('POST', EDGE_PATHS.versions(roundId), revision(from), signal));
        const round = parseRound(isRecord(value) ? value.round : undefined);
        if (round.id !== roundId || round.version !== from + 1)
            throw bad('recapture receipt');
        return round;
    }
    async ask(roundId, prompt, choices = [], from, signal) {
        assertRoundId(roundId);
        if (choices.length > LIMITS.choices)
            throw new AgentKitError('usage', `At most ${LIMITS.choices} choices.`);
        const body = {
            ...(from === undefined ? {} : revision(from)),
            prompt: boundedText(prompt, LIMITS.prompt, 'The prompt'),
            ...(choices.length ? { choices: choices.map(choice => boundedText(choice, LIMITS.choice, 'Each choice')) } : {}),
        };
        return parseReceipt(this.json(await this.edge('POST', EDGE_PATHS.questions(roundId), body, signal)), 'question');
    }
    async feedback(roundId, after = 0, signal) {
        assertRoundId(roundId);
        if (!Number.isSafeInteger(after) || after < 0)
            throw new AgentKitError('usage', '--after must be a cursor from an earlier wait.');
        const page = parseFeedback(this.json(await this.edge('GET', EDGE_PATHS.feedback(roundId, after), undefined, signal)));
        if (page.round.id !== roundId)
            throw bad('feedback round');
        return page;
    }
    async pull(roundId, after = 0, signal) {
        const all = await this.feedback(roundId, after, signal);
        for (let pages = 1; all.has_more && pages < PULL_MAX_PAGES; pages++) {
            const next = await this.feedback(roundId, all.cursor, signal);
            if (next.cursor <= all.cursor)
                throw bad('cursor');
            const submissions = [...all.submissions, ...next.submissions];
            Object.assign(all, next, { submissions });
        }
        return all;
    }
    async wait(roundId, options) {
        const deadline = this.now() + options.timeoutMs;
        let cursor = options.after ?? 0;
        const signal = eitherSignal(this.options.signal, options.signal);
        for (let polls = 1;; polls++) {
            const page = await this.feedback(roundId, cursor, options.signal);
            cursor = page.cursor;
            const status = page.submissions.length ? 'feedback'
                : page.round.state === 'approved' ? 'approved'
                    : page.round.snapshot?.state === 'failed' ? (page.round.snapshot.failure === 'agent_offline' ? 'agent_offline' : 'capture_failed')
                        : page.writes_closed ? 'closed'
                            : null;
            const remaining = deadline - this.now();
            if (status || remaining <= 0)
                return { ...page, status: status ?? 'timeout', polls };
            await this.sleep(Math.min(options.intervalMs, remaining), signal);
            if (signal?.aborted)
                throw cancelled();
        }
    }
    async respond(roundId, summary, status = 'addressed', from, signal) {
        assertRoundId(roundId);
        const body = { summary: boundedText(summary, LIMITS.summary, 'The summary'), status, ...(from === undefined ? {} : revision(from)) };
        return parseReceipt(this.json(await this.edge('POST', EDGE_PATHS.responses(roundId), body, signal)), 'response');
    }
}
