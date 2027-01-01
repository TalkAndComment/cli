import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseContext, parseGeometry, parseViewport, sanitizeOneLine } from './artifact.js';
import { parseFinding, parsePass } from './engine.js';
import { AgentKitError, asAgentKitError, PRO_URL, SEAT_HELP } from './errors.js';
import { boundedBytes, boundedRequest, isRecord, parseJsonBody } from './http.js';
import { assertLabel } from './label.js';
import { parseRoundMedia, parseTime, wellFormed } from './media.js';
import { assertCollection, assertRoundId, checkCaptureTarget, COLLECTION_RULE, isCollection, resolveBaseUrl, resolveEdgeUrl, ROUND_ID } from './url-policy.js';
import { assertVoice, VOICE_RULE, voiceField } from './voices.js';
import { documentText, imageType, sizeText, WALKTHROUGH_LIMITS } from './walkthrough.js';
export const EDGE_PATHS = {
    exchange: '/api/v3/auth/edge_token',
    rounds: '/api/agent/rounds',
    collection: (slug) => `/api/agent/rounds?collection=${slug}`,
    round: (id) => `/api/agent/rounds/${id}`,
    upload: '/api/agent/rounds/upload',
    screenshot: '/api/agent/rounds/screenshot',
    stops: (id) => `/api/agent/rounds/${id}/stops`,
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
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_BLOCKS = 2000;
const MAX_EDGE_BYTES = 1024 * 1024;
export const OUTPUT_MAX_BYTES = 1024 * 1024;
export const MAX_SCREEN_BYTES = 10 * 1024 * 1024;
const SCREEN_TIMEOUT_MS = 60_000;
const TOKEN_SKEW_MS = 30_000;
const CAPTURE_POLL_MS = 3_000;
const PULL_MAX_PAGES = 20;
const NO_SEAT = `This account has no tac.so seat (ineligible). ${SEAT_HELP} Already on Pro? Write to support@talkandcomment.com.`;
export const LIMITS = { prompt: 4000, summary: 20_000, title: 200, choices: 10, choice: 200 };
export function fitFeedbackPage(page, measure, maxBytes, minKeep = 1) {
    if (page.submissions.length <= minKeep || measure(page) <= maxBytes)
        return page;
    let lo = Math.max(1, minKeep);
    let hi = page.submissions.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const candidate = {
            ...page,
            submissions: page.submissions.slice(0, mid),
            cursor: page.submissions[mid - 1].seq,
            has_more: true,
        };
        if (measure(candidate) <= maxBytes)
            lo = mid;
        else
            hi = mid - 1;
    }
    if (lo === page.submissions.length)
        return page;
    return {
        ...page,
        submissions: page.submissions.slice(0, lo),
        cursor: page.submissions[lo - 1].seq,
        has_more: true,
    };
}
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
const oneLine = (value) => sanitizeOneLine(value, 4096);
function revision(value) {
    if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
        throw new AgentKitError('usage', '--from must be the positive version number you reviewed.');
    }
    return { expected_version: value };
}
const parseMode = (value) => (value === 'feedback' || value === 'walkthrough' ? { mode: value } : {});
const parseOrigin = (value) => (value === 'agent_walkthrough' ? { origin: value } : {});
const parseCollection = (value) => (isCollection(value) ? { collection: value } : {});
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
    const round = { id, url: roundUrl(id), state, snapshot, ...parseMode(value.mode), ...parseOrigin(value.origin), ...parseCollection(value.collection) };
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
const isStopIndex = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 200;
function parseReply(note) {
    const { reply_to_stop_id, stop_index, stop_text_excerpt, stop_t_ms } = note;
    if (typeof reply_to_stop_id !== 'string' || !ROUND_ID.test(reply_to_stop_id) || !isStopIndex(stop_index))
        return {};
    return {
        reply_to_stop_id, stop_index,
        ...(typeof stop_text_excerpt === 'string' ? { stop_text_excerpt: stop_text_excerpt.slice(0, 200) } : {}),
        ...(stop_t_ms === null || (typeof stop_t_ms === 'number' && Number.isSafeInteger(stop_t_ms) && stop_t_ms >= 0 && stop_t_ms <= 180_000) ? { stop_t_ms } : {}),
    };
}
function parseReviewer(name) {
    if (name === null)
        return null;
    if (typeof name !== 'string')
        throw bad('reviewer');
    return wellFormed(name).slice(0, 200);
}
function parseMediaList(value) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || value.length > 20)
        throw bad('media');
    return value.flatMap(item => {
        const parsed = parseRoundMedia(item);
        return parsed ? [parsed] : [];
    });
}
function parseSubmission(value, roundId, media) {
    if (!isRecord(value) || !Array.isArray(value.notes) || value.notes.length > 200)
        throw bad('submission');
    return {
        id: str(value.id, 'submission id', 128),
        seq: safeInt(value.seq, 'submission seq'),
        version: safeInt(value.version, 'submission version'),
        created_at: str(value.created_at, 'submission time', 64),
        reviewer: parseReviewer(value.name),
        notes: value.notes.map(note => {
            if (!isRecord(note))
                throw bad('note');
            const voice = isRecord(note.voice) && Number.isSafeInteger(note.voice.ms) ? note.voice.ms : null;
            const screen = optionalStr(note.screen_id ?? note.screenId, 128);
            const context = note.context === undefined ? undefined : parseContext(note.context, roundId, screen, voice);
            if (context && ((voice === null && (note.voice !== null || note.transcript !== null)) ||
                (voice !== null && typeof note.transcript !== 'string')))
                throw bad('screenshot voice');
            const rawAnchor = note.time_anchor === undefined ? null : parseTime(note.time_anchor, media);
            const time_anchor = rawAnchor && (screen === null || rawAnchor.screen_id === screen) ? rawAnchor : null;
            const rawTranscript = optionalStr(note.transcript);
            return {
                id: str(note.id, 'note id', 128),
                text: wellFormed(str(note.text ?? '', 'note text', 100_000)),
                transcript: rawTranscript === null ? null : wellFormed(rawTranscript),
                screen_id: screen,
                ...(context ? { context } : {}),
                geometry: parseGeometry(note.geometry),
                ...(time_anchor ? { time_anchor } : {}),
                voice_ms: voice,
                ...parseReply(note),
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
    const media = parseMediaList(value.media);
    return {
        trust: 'untrusted',
        round,
        ...(media !== undefined ? { media } : {}),
        submissions: value.submissions.map(submission => parseSubmission(submission, round.id, media ?? [])),
        ...(findings.length ? { findings: findings.map(parseFinding) } : {}),
        ...(value.findings_omitted ? { findings_omitted: safeInt(value.findings_omitted, 'findings count') } : {}),
        cursor: safeInt(value.cursor, 'cursor'),
        has_more: value.has_more === true,
        writes_closed: value.writes_closed === true,
    };
}
function parseScreen(asset) {
    const viewport = isRecord(asset) ? parseViewport(asset.viewport) : null;
    if (!isRecord(asset) || typeof asset.id !== 'string' || !ROUND_ID.test(asset.id) || typeof asset.revision_id !== 'string' || !ROUND_ID.test(asset.revision_id) ||
        (asset.device !== 'desktop' && asset.device !== 'phone') || !viewport)
        throw bad('screen');
    const { kind, sha256, blocks } = asset, screen = { id: asset.id, device: asset.device, viewport, revision_id: asset.revision_id };
    if (kind === undefined || kind === 'image')
        return screen;
    if (kind !== 'markdown' || typeof sha256 !== 'string' || !SHA256.test(sha256) || typeof blocks !== 'number' || !Number.isSafeInteger(blocks) || blocks < 1 || blocks > MAX_BLOCKS)
        throw bad('document');
    return { ...screen, kind, sha256, blocks };
}
function parseStopRef(value) {
    if (!isRecord(value) || typeof value.id !== 'string' || !ROUND_ID.test(value.id) || !isStopIndex(value.index) ||
        typeof value.screen_id !== 'string' || !ROUND_ID.test(value.screen_id))
        throw bad('stop');
    return { id: value.id, index: value.index, screen_id: value.screen_id };
}
function parseStop(value) {
    const ref = parseStopRef(value), { geometry: spot, text, replies } = value;
    const geometry = parseGeometry(spot);
    if (!geometry)
        throw bad('stop place');
    return { ...ref, geometry, text: str(text, 'stop text', 6 * WALKTHROUGH_LIMITS.text), replies: safeInt(replies, 'reply count') };
}
function parseDetail(value) {
    if (!isRecord(value) || !Array.isArray(value.assets) || value.assets.length > 20 || !Array.isArray(value.engine_passes) || value.engine_passes.length > 20)
        throw bad('round detail');
    const { stops } = value;
    if (stops !== undefined && (!Array.isArray(stops) || stops.length > 200))
        throw bad('stops');
    const media = parseMediaList(value.media);
    return {
        trust: 'untrusted',
        round: parseRound(value.round),
        screens: value.assets.map((asset) => {
            const screen = parseScreen(asset);
            const name = isRecord(asset) ? oneLine(optionalStr(asset.name, WALKTHROUGH_LIMITS.name)) : null;
            return { ...screen, ...(name ? { name } : {}) };
        }),
        ...(media !== undefined ? { media } : {}),
        engine_passes: value.engine_passes.map(parsePass),
        ...(stops ? { stops: stops.map(parseStop) } : {}),
    };
}
function parsePublished(value, mode, sent) {
    if (!isRecord(value) || value.mode !== mode || !Array.isArray(value.screens) || !Array.isArray(value.stops))
        throw bad(mode);
    const { id, collection, origin } = parseRound(value.round), version = safeInt(value.version, 'version');
    if (value.round_id !== id || value.url !== roundUrl(id) || version < 1 || (sent.roundId ?? id) !== id || (sent.version ?? version) !== version)
        throw bad(mode);
    if (mode === 'feedback' && origin)
        throw bad('kind of round');
    if (value.stops.length !== sent.stops || !value.screens.length || value.screens.length > WALKTHROUGH_LIMITS.pictures || value.screens.length !== (sent.screens ?? value.screens).length)
        throw bad('number of stops or pictures');
    const screens = value.screens.map(parseScreen), stops = value.stops.map(parseStopRef);
    if (sent.screens?.some(({ mime }, i) => (mime === 'text/markdown') !== (screens[i].kind === 'markdown')))
        throw bad('kind of screen');
    if (stops.some((stop, i) => stop.index !== i + 1 || !screens.some(screen => screen.id === stop.screen_id)))
        throw bad('stop');
    return { round_id: id, version, mode, url: roundUrl(id), ...(collection ? { collection } : {}), screens, stops };
}
function parseScreenshot(value) {
    if (!isRecord(value))
        throw bad('screenshot');
    const id = str(value.id, 'round id', 64);
    if (!ROUND_ID.test(id))
        throw bad('round id');
    if (value.url !== roundUrl(id))
        throw bad('round url');
    return { id, url: roundUrl(id) };
}
const recordingFiles = (recordings) => recordings.map(({ stop, mime, bytes }) => ({ field: `audio-${stop}`, mime, bytes }));
function walkthroughForm(json, files) {
    const form = new FormData();
    form.append('walkthrough', json);
    for (const { field, mime, bytes } of files)
        form.append(field, new Blob([bytes], { type: mime }), `${field}.${mime.slice(mime.indexOf('/') + 1)}`);
    return form;
}
const newRound = ({ title, url, collection }) => ({
    ...(title === undefined ? {} : { title: boundedText(title, LIMITS.title, 'The title') }), ...(url === undefined ? {} : { url: checkCaptureTarget(url) }),
    ...(collection === undefined ? {} : { collection: assertCollection(collection) }),
});
const screenDetails = (screens) => screens.map(screen => (screen.mime === 'text/markdown' ? { kind: 'markdown', name: screen.name } : { name: screen.name, device: screen.device }));
function sealedForm(details, screens, recordings = []) {
    const json = JSON.stringify(details);
    const files = [...screens.map(({ mime, bytes }, i) => ({ field: `screen-${i + 1}`, mime, bytes })), ...recordingFiles(recordings)], hash = createHash('sha256').update(json);
    for (const { field, mime, bytes } of files)
        hash.update(`\n${field} ${mime} ${bytes.length}\n`).update(bytes);
    return { form: walkthroughForm(json, files), headers: { 'Idempotency-Key': `tac-${hash.digest('hex')}` } };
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
        ...parseMode(value.mode),
        ...parseOrigin(value.origin),
        ...parseCollection(value.collection),
        status,
        version: positiveInt(value.version),
        approved_version: positiveInt(value.approved_version),
        ...(Number.isSafeInteger(value.cursor) && value.cursor >= 0 ? { cursor: value.cursor } : {}),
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
export async function sleepFor(ms, signal) {
    try {
        await delay(ms, undefined, { signal });
    }
    catch {
        throw new AgentKitError('timeout', 'The wait was cancelled.');
    }
}
const REFUSALS = {
    stops_exist: ['round_closed', 'This walkthrough already has other stops, and they stay as they are. Publish a new walkthrough.'],
    walkthrough_published: ['round_closed', 'The stops of a walkthrough belong to its pictures, so there is no new version of it. Publish a new walkthrough.'],
    source_mismatch: ['round_closed', 'This round does not take its next version this way. One opened with tac_publish_review takes it from there, and a captured page from a recapture.'],
    capture_pending: ['round_closed', 'The pictures are not there yet. Send the stops again in a minute.'],
    not_agent_walkthrough: ['round_closed', 'Stops go only on a walkthrough that an agent opened. Publish a new walkthrough.'],
    round_has_notes: ['round_closed', 'Someone already left a note on this walkthrough, so it takes no stops. Publish a new walkthrough.'],
    invalid_image: ['usage', 'tac.so could not read a picture. Send PNG or baseline JPEG files; progressive JPEG does not work.'],
    invalid_upload: ['usage', 'tac.so rejected the screenshot upload. Send one PNG or baseline JPEG up to 10 MiB and a title up to 200 characters.'],
    invalid_url: ['usage', 'The screenshot URL must be a public https address, or left empty.'],
    invalid_note: ['usage', 'tac.so rejected the opening note. Keep text under 4,000 characters.'],
    invalid_voice: ['usage', `tac.so refused the voice. ${VOICE_RULE}`],
    key_reused: ['round_closed', 'This Idempotency-Key belongs to another screenshot or note.'],
    invalid_stop: ['usage', 'tac.so refused a stop. Check its picture, place, text and recording.'],
    invalid_markdown: ['usage', `tac.so could not read a document. Send Markdown in UTF-8 that is not empty, up to ${sizeText(WALKTHROUGH_LIMITS.documentBytes)} and ${MAX_BLOCKS} blocks.`],
    unknown_block: ['usage', 'A document has no such block. Give the exact words of one block in quote. If several blocks have them, add block_id.'],
    unknown_screen: ['usage', 'The round has no such picture. talkandcomment rounds inspect lists the ones it has.'],
    invalid_collection: ['usage', COLLECTION_RULE],
    not_reviewable: ['round_closed', 'Audio rounds cannot be reviewed by a review engine.'],
};
const BAD_RECORDING = 'tac.so could not read the voice recording. Send an MP4 or WebM audio file up to 2 MiB and 60 seconds.';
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
        if (options.label !== undefined)
            assertLabel(options.label);
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? sleepFor;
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
        if (result.status === 403) {
            let code = '';
            try {
                const parsed = JSON.parse(result.body);
                if (isRecord(parsed) && typeof parsed.code === 'string' && CODE.test(parsed.code))
                    code = parsed.code;
            }
            catch {
            }
            if (code === 'ineligible') {
                throw new AgentKitError('forbidden', NO_SEAT, 403);
            }
            if (code === 'pro_required' || code === 'agent_kit_required') {
                throw new AgentKitError('forbidden', `Agent Kit needs Pro (${code}): ${PRO_URL}`, 403);
            }
            throw new AgentKitError('forbidden', `This account cannot use the Agent Kit${code ? ` (${code})` : ''}.`, 403);
        }
        if (result.status === 429)
            throw new AgentKitError('unavailable', 'Too many key exchanges; retry later.', 429, result.retryAfter);
        if (result.status >= 500)
            throw new AgentKitError('unavailable', `${origin} cannot check agent keys right now (${result.status}).`, result.status, result.retryAfter);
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
        const form = payload instanceof FormData;
        const result = await this.signed(token => boundedRequest(`${this.edgeUrl}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                ...(this.options.label === undefined ? {} : { 'X-TAC-Agent-Label': this.options.label }),
                ...(payload === undefined || form ? {} : { 'Content-Type': 'application/json' }),
                ...headers,
            },
            ...(payload === undefined ? {} : { body: form ? payload : JSON.stringify(payload) }),
        }, { ...this.http(MAX_EDGE_BYTES, signal), ...(form ? { timeoutMs: this.options.timeoutMs ?? SCREEN_TIMEOUT_MS } : {}) }), signal);
        if (result.status >= 200 && result.status < 300)
            return result;
        throw this.edgeError(result, path);
    }
    edgeError(result, path) {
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
        if (s === 402 && code === 'round_limit') {
            return new AgentKitError('quota', 'Active round limit reached (round_limit). Close an open round to free a slot, or upgrade at https://talkandcomment.com/pricing.', s);
        }
        if (s === 402 && code === 'capture_limit') {
            return new AgentKitError('quota', '24-hour capture limit reached (capture_limit). Wait for the 24h window to reset, or upgrade at https://talkandcomment.com/pricing.', s);
        }
        if (s === 402 || code === 'quota_exceeded')
            return new AgentKitError('quota', `Round quota reached for this plan${suffix}. Upgrade at https://talkandcomment.com/pricing.`, s);
        if (s === 403 && code === 'ineligible') {
            return new AgentKitError('forbidden', NO_SEAT, s);
        }
        if (s === 403 && (code === 'agent_kit_required' || code === 'pro_required')) {
            return new AgentKitError('forbidden', `Agent Kit needs Pro${suffix}: ${PRO_URL}`, s);
        }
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
        if (s === 400 && code === 'invalid_voice' && path === EDGE_PATHS.screenshot)
            return new AgentKitError('usage', BAD_RECORDING, s);
        if ((s === 400 || s === 409 || s === 422) && Object.hasOwn(REFUSALS, code)) {
            const [kind, message] = REFUSALS[code];
            return new AgentKitError(kind, `${message}${suffix}`, s);
        }
        if (s === 409 || s === 410)
            return new AgentKitError('round_closed', `The round no longer accepts this action${suffix}.`, s);
        if (s === 451 && code === 'audio_blocked')
            return new AgentKitError('round_closed', 'This audio was taken down after a notice (audio_blocked).', s);
        if (s === 429)
            return new AgentKitError('unavailable', 'tac.so is rate limiting this key; retry later.', s, result.retryAfter);
        if (s === 400 || s === 413 || s === 422)
            return new AgentKitError('usage', `tac.so rejected the request${suffix}.`, s);
        if (s >= 500)
            return new AgentKitError('unavailable', `tac.so is unavailable (${s}).`, s, result.retryAfter);
        return new AgentKitError('upstream', `tac.so answered ${s}${suffix}.`, s);
    }
    json(result) {
        return parseJsonBody(result, this.edgeUrl);
    }
    async identity() {
        return parseIdentity(await this.edgeToken());
    }
    async rounds(collection, signal) {
        const path = collection === undefined ? EDGE_PATHS.rounds : EDGE_PATHS.collection(assertCollection(collection));
        const value = this.json(await this.edge('GET', path, undefined, signal));
        if (!isRecord(value) || !Array.isArray(value.rounds) || value.rounds.length > 200)
            throw bad('round list');
        const rounds = value.rounds.map(parseSummary);
        return collection === undefined ? rounds : rounds.filter(round => round.collection === collection);
    }
    async collections(signal) {
        const value = this.json(await this.edge('GET', EDGE_PATHS.rounds, undefined, signal));
        if (!isRecord(value) || !Array.isArray(value.rounds) || value.rounds.length > 200)
            throw bad('round list');
        if (value.collections !== undefined) {
            if (!Array.isArray(value.collections) || value.collections.length > 200)
                throw bad('collections');
            return [...new Set(value.collections.filter(isCollection))].sort();
        }
        const rounds = value.rounds.map(parseSummary);
        return [...new Set(rounds.flatMap(round => (round.collection ? [round.collection] : [])))].sort();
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
    async downloadDocument(roundId, screenId, { maxBytes = WALKTHROUGH_LIMITS.documentBytes, expectedSha256, signal } = {}) {
        assertRoundId(roundId);
        if (!ROUND_ID.test(screenId))
            throw new AgentKitError('usage', 'A screen id comes from rounds inspect.');
        const result = await this.signed(token => boundedBytes(`${this.edgeUrl}${EDGE_PATHS.asset(roundId, screenId)}`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'text/plain' }, redirect: 'error' }, this.http(Math.min(maxBytes, WALKTHROUGH_LIMITS.documentBytes), signal)), signal);
        if (result.status !== 200)
            throw this.edgeError({ ...result, body: new TextDecoder().decode(result.bytes.subarray(0, 4096)) });
        if (expectedSha256 !== undefined && createHash('sha256').update(result.bytes).digest('hex') !== expectedSha256)
            throw bad('document');
        const text = documentText(result.bytes);
        if (text === null)
            throw bad('document');
        return text;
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
    async capture(pageUrl, title, signal, { walkthrough = false, collection } = {}) {
        const url = checkCaptureTarget(pageUrl, this.options.allowLocal);
        const body = { url, ...(title === undefined ? {} : { title: boundedText(title, LIMITS.title, 'The title') }), ...(walkthrough ? { walkthrough } : {}), ...(collection === undefined ? {} : { collection: assertCollection(collection) }) };
        const value = this.json(await this.edge('POST', EDGE_PATHS.rounds, body, signal));
        const round = parseRound(isRecord(value) ? value.round : undefined);
        if (walkthrough && round.origin !== 'agent_walkthrough')
            throw bad('kind of round');
        return round;
    }
    async publish(mode, path, payload, sent, signal, headers) {
        try {
            return parsePublished(this.json(await this.edge('POST', path, payload, signal, headers)), mode, sent);
        }
        catch (error) {
            if (!(error instanceof AgentKitError) || error.status !== 413)
                throw error;
            const { documentBytes, pictureBytes, recordingBytes, totalBytes } = WALKTHROUGH_LIMITS;
            throw new AgentKitError('too_large', `The upload is too large for tac.so. A document can have ${sizeText(documentBytes)}, a picture ${sizeText(pictureBytes)}, a recording ${sizeText(recordingBytes)}, and all of them ${sizeText(totalBytes)} together. A picture with very many pixels, like a long page, is refused too.`, 413);
        }
    }
    async screenshot({ picture, title, url, collection, note, voice }, signal) {
        if (picture.bytes.byteLength === 0 || picture.bytes.byteLength > MAX_SCREEN_BYTES) {
            throw new AgentKitError('usage', `The screenshot must be between 1 byte and ${MAX_SCREEN_BYTES / 1024 / 1024} MiB.`);
        }
        if (voice && (voice.bytes.byteLength === 0 || voice.bytes.byteLength > WALKTHROUGH_LIMITS.recordingBytes)) {
            throw new AgentKitError('usage', `The voice recording must be between 1 byte and ${WALKTHROUGH_LIMITS.recordingBytes / 1024 / 1024} MiB.`);
        }
        const checkedTitle = title === undefined ? undefined : boundedText(title, LIMITS.title, 'The title');
        const checkedUrl = url === undefined ? undefined : checkCaptureTarget(url, this.options.allowLocal);
        if (checkedUrl !== undefined && !this.options.allowLocal && !checkedUrl.startsWith('https://')) {
            throw new AgentKitError('usage', 'The screenshot URL must be a public https address.');
        }
        const checkedCollection = collection === undefined ? undefined : assertCollection(collection);
        const checkedNote = note === undefined ? undefined : boundedText(note, LIMITS.prompt, 'The note');
        const noteJson = checkedNote === undefined ? undefined : JSON.stringify({ text: checkedNote });
        const form = new FormData();
        const picExt = picture.mime === 'image/png' ? 'png' : 'jpg';
        form.append('picture', new Blob([picture.bytes], { type: picture.mime }), `picture.${picExt}`);
        if (checkedTitle !== undefined)
            form.append('title', checkedTitle);
        if (checkedUrl !== undefined)
            form.append('url', checkedUrl);
        if (checkedCollection !== undefined)
            form.append('collection', checkedCollection);
        if (noteJson !== undefined)
            form.append('note', noteJson);
        if (voice !== undefined) {
            const voiceExt = voice.mime === 'audio/mp4' ? 'mp4' : 'webm';
            form.append('voice', new Blob([voice.bytes], { type: voice.mime }), `voice.${voiceExt}`);
        }
        const hash = createHash('sha256').update(JSON.stringify({
            title: checkedTitle ?? null,
            url: checkedUrl ?? null,
            collection: checkedCollection ?? null,
            note: noteJson ?? null,
        }));
        hash.update(`\npicture ${picture.mime} ${picture.bytes.byteLength}\n`).update(picture.bytes);
        if (voice !== undefined) {
            hash.update(`\nvoice ${voice.mime} ${voice.bytes.byteLength}\n`).update(voice.bytes);
        }
        const idempotencyKey = `tac-${hash.digest('hex')}`;
        try {
            return parseScreenshot(this.json(await this.edge('POST', EDGE_PATHS.screenshot, form, signal, { 'Idempotency-Key': idempotencyKey })));
        }
        catch (error) {
            if (!(error instanceof AgentKitError) || error.status !== 413)
                throw error;
            throw new AgentKitError('too_large', `The screenshot upload is too large for tac.so. A picture can be up to ${MAX_SCREEN_BYTES / 1024 / 1024} MiB and a voice note up to ${WALKTHROUGH_LIMITS.recordingBytes / 1024 / 1024} MiB.`, 413);
        }
    }
    async publishWalkthrough({ title, url, collection, screens, stops, recordings = [], voice }, signal) {
        const { form, headers } = sealedForm({ ...newRound({ title, url, collection }), ...voiceField(voice), screens: screenDetails(screens), stops }, screens, recordings);
        return this.publish('walkthrough', EDGE_PATHS.upload, form, { stops: stops.length, screens }, signal, headers);
    }
    async publishReview({ title, url, collection, screens, round, from }, signal) {
        if (round === undefined && from !== undefined)
            throw new AgentKitError('usage', 'A version goes with the round it is on. Name the round too, or leave the version out to open a new one.');
        if (round !== undefined && (title !== undefined || url !== undefined || collection !== undefined))
            throw new AgentKitError('usage', 'A title, url or collection is for a new review. This round has its own already.');
        if (round !== undefined && from === undefined)
            throw new AgentKitError('usage', 'The next version of a round needs the version it replaces, the one you worked from.');
        const place = round === undefined || from === undefined ? newRound({ title, url, collection }) : { round_id: assertRoundId(round), ...revision(from) };
        const { form, headers } = sealedForm({ mode: 'feedback', ...place, screens: screenDetails(screens) }, screens);
        const made = await this.publish('feedback', EDGE_PATHS.upload, form, { stops: 0, screens, ...(from === undefined ? {} : { roundId: round, version: from + 1 }) }, signal, headers);
        return { round_id: made.round_id, version: made.version, mode: made.mode, url: made.url, ...(made.collection === undefined ? {} : { collection: made.collection }), screens: made.screens };
    }
    async addStops(roundId, version, stops, recordings = [], signal, { voice } = {}) {
        assertRoundId(roundId);
        const body = { expected_version: version, ...voiceField(voice), stops };
        return this.publish('walkthrough', EDGE_PATHS.stops(roundId), recordings.length ? walkthroughForm(JSON.stringify(body), recordingFiles(recordings)) : body, { stops: stops.length, roundId, version }, signal);
    }
    async captureWalkthrough(pageUrl, { title, collection, stops, recordings, voice, timeoutMs, signal }) {
        if (voice !== undefined)
            assertVoice(voice);
        const deadline = this.now() + timeoutMs;
        const either = eitherSignal(this.options.signal, signal);
        const round = await this.capture(pageUrl, title, signal, { walkthrough: true, collection });
        try {
            for (;;) {
                const { round: { version = 1, snapshot }, screens } = await this.roundDetail(round.id, signal);
                if (snapshot?.state === 'failed')
                    throw new AgentKitError('capture_failed', `The page capture failed${snapshot.failure ? ` (${snapshot.failure})` : ''}.`);
                if (screens.length && (!snapshot || snapshot.state === 'complete'))
                    return { round, published: await this.addStops(round.id, version, stops, recordings, signal, { voice }) };
                const remaining = deadline - this.now();
                if (remaining <= 0)
                    return { round };
                await this.sleep(Math.min(CAPTURE_POLL_MS, remaining), either);
                if (either?.aborted)
                    throw cancelled();
            }
        }
        catch (error) {
            const { code, message, status } = asAgentKitError(error);
            throw new AgentKitError(code, `${message} The round: ${round.url}`, status);
        }
    }
    async recapture(roundId, from, signal) {
        assertRoundId(roundId);
        const value = this.json(await this.edge('POST', EDGE_PATHS.versions(roundId), revision(from), signal));
        const round = parseRound(isRecord(value) ? value.round : undefined);
        if (round.id !== roundId || round.version !== from + 1)
            throw bad('recapture receipt');
        return round;
    }
    async ask(roundId, prompt, choices = [], from, signal, { voice } = {}) {
        assertRoundId(roundId);
        if (choices.length > LIMITS.choices)
            throw new AgentKitError('usage', `At most ${LIMITS.choices} choices.`);
        const body = {
            ...(from === undefined ? {} : revision(from)),
            prompt: boundedText(prompt, LIMITS.prompt, 'The prompt'),
            ...(choices.length ? { choices: choices.map(choice => boundedText(choice, LIMITS.choice, 'Each choice')) } : {}),
            ...voiceField(voice),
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
    async pull(roundId, after = 0, signal, { maxPages = PULL_MAX_PAGES, fits = () => true, budget } = {}) {
        let all = await this.feedback(roundId, after, signal);
        if (budget && budget.measure(all) > budget.maxBytes) {
            return fitFeedbackPage(all, budget.measure, budget.maxBytes, 1);
        }
        let room = fits(all);
        for (let pages = 1; room && all.has_more && pages < maxPages; pages++) {
            const next = await this.feedback(roundId, all.cursor, signal);
            if (next.cursor <= all.cursor)
                throw bad('cursor');
            const longer = { ...all, ...next, submissions: [...all.submissions, ...next.submissions] };
            if (budget && budget.measure(longer) > budget.maxBytes) {
                const trimmed = fitFeedbackPage(longer, budget.measure, budget.maxBytes, all.submissions.length);
                if (trimmed.submissions.length > all.submissions.length)
                    return trimmed;
                if (all.submissions.length === 0)
                    return { ...all, has_more: true };
                return { ...all, has_more: true };
            }
            room = fits(longer);
            if (room)
                all = longer;
        }
        return all;
    }
    async wait(roundId, options) {
        const deadline = this.now() + options.timeoutMs;
        let cursor = options.after ?? 0;
        const signal = eitherSignal(this.options.signal, options.signal);
        for (let polls = 1;; polls++) {
            const pullOpts = options.budget || options.fits ? { ...(options.budget ? { budget: options.budget } : {}), ...(options.fits ? { fits: options.fits } : {}) } : undefined;
            const page = await this.pull(roundId, cursor, options.signal, pullOpts);
            cursor = page.cursor;
            const status = page.submissions.length ? 'feedback'
                : page.round.state === 'approved' ? 'approved'
                    : page.round.snapshot?.state === 'failed' ? (page.round.snapshot.failure === 'agent_offline' ? 'agent_offline' : 'capture_failed')
                        : page.writes_closed ? 'closed'
                            : null;
            const remaining = deadline - this.now();
            if (page.has_more && !page.submissions.length && remaining > 0)
                continue;
            if (status || remaining <= 0)
                return { ...page, status: status ?? 'timeout', polls };
            await this.sleep(Math.min(options.intervalMs, remaining), signal);
            if (signal?.aborted)
                throw cancelled();
        }
    }
    async respond(roundId, summary, status = 'addressed', from, signal, { voice } = {}) {
        assertRoundId(roundId);
        const body = { summary: boundedText(summary, LIMITS.summary, 'The summary'), ...voiceField(voice), status, ...(from === undefined ? {} : revision(from)) };
        return parseReceipt(this.json(await this.edge('POST', EDGE_PATHS.responses(roundId), body, signal)), 'response');
    }
}
