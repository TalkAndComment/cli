import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { parsePointerTelemetry } from './telemetry/schema.js';
import { assertRoundId, ROUND_ID } from './url-policy.js';
const invalid = () => new AgentKitError('bad_response', 'Invalid screenshot feedback context.');
export function roundReference(input) {
    return assertRoundId(input.startsWith('https://tac.so/r/') ? input.slice('https://tac.so/r/'.length) : input);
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
        source: input.source, viewport: view, pointer_events: pointer, transcript_segments: cues,
        ...(typeof input.finding_id === 'string' && ROUND_ID.test(input.finding_id) ? { finding_id: input.finding_id } : {}) };
}
