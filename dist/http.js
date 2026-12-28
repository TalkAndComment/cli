import { AgentKitError } from './errors.js';
export async function boundedRequest(url, init, options) {
    const { bytes, ...result } = await boundedBytes(url, init, options);
    return { ...result, body: new TextDecoder().decode(bytes) };
}
export async function boundedBytes(url, init, options) {
    const target = new URL(url);
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const label = `${init.method} ${target.origin}${target.pathname}`;
    try {
        const response = await options.fetch(url, { redirect: 'manual', ...init, credentials: 'omit', signal });
        options.debug?.(`${label} -> ${response.status}`);
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
            await response.body?.cancel();
            throw new AgentKitError('unexpected_redirect', `${target.origin} answered with a redirect; the kit does not follow redirects.`, response.status);
        }
        if (response.headers.get('cf-mitigated') === 'challenge') {
            await response.body?.cancel();
            throw new AgentKitError('challenged', `Cloudflare challenged this request to ${target.origin} before it reached TAC; command-line clients cannot solve it.`, response.status);
        }
        const declared = Number(response.headers.get('content-length') ?? NaN);
        if (declared > options.maxBytes) {
            await response.body?.cancel();
            throw new AgentKitError('too_large', `The response from ${target.origin} exceeds ${options.maxBytes} bytes.`);
        }
        const bytes = await readCapped(response, options.maxBytes, target.origin);
        const wait = /^[1-9]\d{0,5}$/.exec(response.headers.get('retry-after') ?? '')?.[0];
        return { status: response.status, contentType: (response.headers.get('content-type') ?? '').toLowerCase(), ...(wait ? { retryAfter: Number(wait) } : {}), bytes };
    }
    catch (error) {
        if (error instanceof AgentKitError)
            throw error;
        if (timeout.aborted)
            throw new AgentKitError('timeout', `${target.origin} did not answer within ${Math.round(options.timeoutMs / 1000)}s.`);
        if (options.signal?.aborted)
            throw new AgentKitError('timeout', 'The request was cancelled.');
        throw new AgentKitError('network', `Could not reach ${target.origin}.`);
    }
}
async function readCapped(response, maxBytes, origin) {
    if (!response.body)
        return new Uint8Array();
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done)
            break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw new AgentKitError('too_large', `The response from ${origin} exceeds ${maxBytes} bytes.`);
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}
export function parseJsonBody(result, origin) {
    if (!result.contentType.includes('json'))
        throw new AgentKitError('bad_response', `${origin} did not answer with JSON.`, result.status);
    try {
        return JSON.parse(result.body);
    }
    catch {
        throw new AgentKitError('bad_response', `${origin} answered with malformed JSON.`, result.status);
    }
}
export function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
