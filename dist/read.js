import { AgentKitError } from './errors.js';
import { boundedRequest, isRecord, parseJsonBody } from './http.js';
import { parsePointerTelemetry } from './telemetry/schema.js';
import { parseNoteRef, resolveBaseUrl } from './url-policy.js';
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_READ_TIMEOUT_MS = 15_000;
const MAX_FIELD_CHARS = 1_000_000;
export async function readNote(ref, options) {
    const format = options.format ?? 'json';
    const baseUrl = resolveBaseUrl(options.baseUrl, options.allowLocal);
    const { uid, origin } = parseNoteRef(ref, baseUrl, options.allowLocal);
    const result = await boundedRequest(`${origin}/p/${uid}.${format}`, { method: 'GET', headers: { Accept: format === 'json' ? 'application/json' : 'text/markdown' } }, { ...options.http, timeoutMs: options.http.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS, maxBytes: MAX_NOTE_BYTES });
    if (result.status === 404)
        throw new AgentKitError('not_found', `No public voice note ${uid}.`, 404);
    if (result.status === 403) {
        if (/json|markdown/.test(result.contentType))
            throw new AgentKitError('access_required', `Voice note ${uid} is not shared outside its team.`, 403);
        throw new AgentKitError('challenged', `${origin} refused the read before it reached TAC (403 ${result.contentType || 'without a type'}).`, 403);
    }
    if (result.status === 429)
        throw new AgentKitError('unavailable', `${origin} is rate limiting reads; retry later.`, 429);
    if (result.status >= 500)
        throw new AgentKitError('unavailable', `${origin} is unavailable (${result.status}).`, result.status);
    if (result.status !== 200)
        throw new AgentKitError('upstream', `${origin} answered ${result.status}.`, result.status);
    let fields;
    if (format === 'json') {
        const parsed = parseJsonBody(result, origin);
        if (!isRecord(parsed))
            throw new AgentKitError('bad_response', `${origin} answered with an unexpected note shape.`);
        fields = parsed;
    }
    else {
        if (!/^text\/(?:markdown|plain)\b/.test(result.contentType))
            throw new AgentKitError('bad_response', `${origin} did not answer with Markdown.`);
        fields = parseNoteMarkdown(result.body);
    }
    return normalizeNote(uid, origin, fields);
}
export function parseNoteMarkdown(markdown) {
    const fields = {};
    let key = null;
    let lines = [];
    const flush = () => {
        if (key === null)
            return;
        let start = 0;
        let end = lines.length;
        while (end > start && lines[end - 1] === '')
            end--;
        while (start < end && lines[start] === '')
            start++;
        let value = '';
        if (start < end) {
            const stripped = new Array(end - start);
            for (let i = start; i < end; i++) {
                const line = lines[i];
                stripped[i - start] = line.startsWith('    ') ? line.slice(4) : line;
            }
            value = stripped.join('\n');
        }
        if (value === '')
            fields[key] = null;
        else if (key === 'duration_seconds')
            fields[key] = Number(value);
        else if (key === 'pointer_events')
            fields[key] = jsonOrText(value);
        else
            fields[key] = value;
    };
    for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
        const header = /^## ([a-z_]{1,40})$/.exec(line);
        if (header?.[1]) {
            flush();
            key = header[1];
            lines = [];
        }
        else if (key !== null) {
            lines.push(line);
        }
    }
    flush();
    return fields;
}
function jsonOrText(value) {
    try {
        return JSON.parse(value);
    }
    catch {
        return value;
    }
}
function text(fields, key, warnings) {
    const value = fields[key];
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'string' || value.length > MAX_FIELD_CHARS) {
        warnings.push(`${key}_invalid`);
        return null;
    }
    return value;
}
function httpUrl(value) {
    if (!value)
        return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    }
    catch {
        return null;
    }
}
function normalizeNote(uid, origin, fields) {
    const warnings = [];
    const duration = fields.duration_seconds;
    const durationValid = typeof duration === 'number' && Number.isFinite(duration) && duration >= 0;
    if (duration !== undefined && duration !== null && !durationValid)
        warnings.push('duration_seconds_invalid');
    let pointerEvents = null;
    if (fields.pointer_events !== undefined && fields.pointer_events !== null) {
        try {
            pointerEvents = parsePointerTelemetry(fields.pointer_events);
        }
        catch {
            warnings.push('pointer_events_invalid');
        }
    }
    return {
        uid,
        title: text(fields, 'title', warnings),
        transcript: text(fields, 'transcript', warnings),
        duration_seconds: durationValid ? duration : null,
        source_url: httpUrl(text(fields, 'source_url', warnings)),
        source_host: text(fields, 'source_host', warnings),
        url: `${origin}/p/${uid}`,
        audio_url: httpUrl(text(fields, 'audio_url', warnings)),
        created_at: text(fields, 'created_at', warnings),
        review_status: text(fields, 'review_status', warnings),
        pointer_events: pointerEvents,
        warnings,
    };
}
