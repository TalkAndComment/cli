import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { sanitizeOneLine } from './media.js';
import { parsePointerTelemetry } from './telemetry/schema.js';
import { assertRoundId, ROUND_ID } from './url-policy.js';
export { sanitizeOneLine };
const invalid = () => new AgentKitError('bad_response', 'Invalid screenshot feedback context.');
const ROUND_LINK = /^\/r\/([A-Za-z0-9_-]{8,64})\/?$/;
const GUEST_LINK = /^\/g\/([A-Za-z0-9_-]{8,64})(?:\/|$)/;
const VERSION_QUERY = /^\?version=[1-9][0-9]{0,9}$/;
const guestError = () => new AgentKitError('usage', 'That is a guest link; pass the round id or https://tac.so/r/<id>.');
export function roundReference(input) {
    if (ROUND_ID.test(input))
        return assertRoundId(input);
    if (input.startsWith('tac://') || input.startsWith('https://')) {
        let url;
        try {
            url = new URL(input);
        }
        catch {
            return assertRoundId(input);
        }
        const validMeta = !url.username && !url.password && !url.port && !url.hash && (!url.search || VERSION_QUERY.test(url.search));
        if (url.protocol === 'tac:') {
            if (url.hostname === 'g')
                throw guestError();
            const match = /^\/([A-Za-z0-9_-]{8,64})\/?$/.exec(url.pathname);
            if (url.hostname === 'r' && validMeta && match?.[1])
                return assertRoundId(match[1]);
        }
        else if (url.hostname === 'tac.so' || url.hostname === 'www.tac.so') {
            if (GUEST_LINK.test(url.pathname))
                throw guestError();
            const match = ROUND_LINK.exec(url.pathname);
            if (validMeta && match?.[1])
                return assertRoundId(match[1]);
        }
    }
    return assertRoundId(input);
}
export const BLOCK_ID = /^b[1-9]\d{0,4}$/;
export const QUOTE_CHARS = 280;
export const BLOCK_KINDS = ['heading', 'paragraph', 'list', 'code', 'quote', 'table', 'rule'];
const quoted = (value, max) => typeof value === 'string' && value.length <= 4 * max;
export function parseBlock(value) {
    if (value === null || value === undefined)
        return {};
    const kind = isRecord(value) ? BLOCK_KINDS.find(each => each === value.kind) : undefined;
    if (!isRecord(value) || !kind || !quoted(value.text, 200) || (value.section !== null && !quoted(value.section, 120)))
        throw invalid();
    return { block: { kind, text: value.text, section: value.section } };
}
const isUnit = (n) => typeof n === 'number' && n >= 0 && n <= 1;
function unitPoint(value) {
    if (!isRecord(value) || !isUnit(value.x) || !isUnit(value.y))
        throw invalid();
    return { x: value.x, y: value.y };
}
export function parseGeometry(value) {
    if (value === null || value === undefined)
        return null;
    if (!isRecord(value))
        throw invalid();
    if (value.kind === 'pin')
        return { kind: 'pin', point: unitPoint(value.point) };
    if (value.kind === 'block') {
        const { block_id, quote = null } = value;
        if (typeof block_id !== 'string' || !BLOCK_ID.test(block_id) || (quote !== null && !quoted(quote, QUOTE_CHARS)))
            throw invalid();
        return { kind: 'block', block_id, ...(quote === null ? {} : { quote }) };
    }
    if (value.kind === 'region') {
        const { x, y, width, height } = value;
        if (!isUnit(x) || !isUnit(y) || !isUnit(width) || !isUnit(height) || x === 1 || y === 1 || !width || !height || x + width > 1 + 1e-9 || y + height > 1 + 1e-9)
            throw invalid();
        return { kind: 'region', x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
    }
    if (value.kind !== 'drawing' || !Array.isArray(value.points) || value.points.length < 2 || value.points.length > 10_000)
        throw invalid();
    let left = 1, top = 1, right = 0, bottom = 0;
    for (const raw of value.points) {
        const { x, y } = unitPoint(raw);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }
    return { kind: 'drawing', box: { x: left, y: top, w: right - left, h: bottom - top } };
}
export function parseViewport(value) {
    if (!isRecord(value))
        return null;
    const { w, h, dpr } = value;
    if (typeof w !== 'number' || !Number.isSafeInteger(w) || w < 1 || w > 16000 ||
        typeof h !== 'number' || !Number.isSafeInteger(h) || h < 1 || h > 16000 ||
        typeof dpr !== 'number' || !(dpr > 0 && dpr <= 8))
        return null;
    return { w, h, dpr };
}
export function parseContext(input, roundId, screenId, ms) {
    if (!isRecord(input) || input.trust !== 'untrusted' || !screenId || input.screen_id !== screenId ||
        !ROUND_ID.test(screenId) || input.round_id !== roundId || typeof input.revision_id !== 'string' ||
        !ROUND_ID.test(input.revision_id) || (input.source !== 'operator' && input.source !== 'agent' && input.source !== 'public'))
        throw invalid();
    const view = parseViewport(input.viewport);
    if (!view || !Array.isArray(input.transcript_segments) || input.transcript_segments.length > 64)
        throw invalid();
    let end = 0, chars = 0;
    const cues = input.transcript_segments.map(cue => {
        if (!isRecord(cue) || typeof cue.start_ms !== 'number' || !Number.isSafeInteger(cue.start_ms) ||
            typeof cue.end_ms !== 'number' || !Number.isSafeInteger(cue.end_ms) || cue.start_ms < end ||
            cue.end_ms <= cue.start_ms || cue.end_ms > (ms ?? 0) || typeof cue.text !== 'string' ||
            !cue.text.trim() || (chars += cue.text.length) > 4000)
            throw invalid();
        end = cue.end_ms;
        return { start_ms: cue.start_ms, end_ms: end, text: cue.text };
    });
    let pointer = null;
    if (ms !== null) {
        if (ms <= 0 || ms > 60000 || !cues.length)
            throw invalid();
        try {
            pointer = parsePointerTelemetry(input.pointer_events);
        }
        catch {
            throw invalid();
        }
        if (pointer.duration_ms !== ms || pointer.viewport.w !== view.w || pointer.viewport.h !== view.h ||
            pointer.viewport.dpr !== view.dpr || pointer.events.length > 240 || pointer.events.some(e => (e.kind !== 'click' && e.kind !== 'move') || e.scroll_y !== 0 || e.x > view.w || e.y > view.h ||
            !Number.isSafeInteger(e.x) || !Number.isSafeInteger(e.y) || !Number.isSafeInteger(e.t_ms) ||
            e.t_ms > ms || e.selector !== undefined || e.element_text !== undefined ||
            e.bbox !== undefined))
            throw invalid();
    }
    else if (input.pointer_events !== null || cues.length)
        throw invalid();
    return { trust: 'untrusted', round_id: roundId, revision_id: input.revision_id, screen_id: screenId,
        source: input.source, viewport: view, pointer_events: pointer, transcript_segments: cues, ...parseBlock(input.block),
        ...(typeof input.finding_id === 'string' && ROUND_ID.test(input.finding_id) ? { finding_id: input.finding_id } : {}) };
}
