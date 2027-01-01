import { sleepFor } from './edge-client.js';
import { bad, match, parseFindingText, time, whole } from './engine.js';
import { AgentKitError, asAgentKitError } from './errors.js';
import { boundedRequest, isRecord, parseJsonBody } from './http.js';
import { later } from './queue.js';
import { checkPublicTarget, resolveEdgeUrl } from './url-policy.js';
export const AUDIT_PATH = '/api/audit';
export const AUDIT = { intervalMs: 2_000, timeoutMs: 120_000, requestMs: 30_000, maxBytes: 256 * 1024 };
const ID = /^[a-z2-9]{26}$/;
const STATUSES = ['waiting', 'capturing', 'measuring', 'done', 'failed'];
const DEVICES = ['desktop', 'phone'];
const TROUBLES = {
    not_public: 'The page is not public: it could only be reached from inside a network, or the site asked for a password.',
    capture_failed: 'The page did not open. Check the address, or try again in a minute.',
    screens_too_large: 'The page loads more than the camera takes.',
    timed_out: 'The page took too long to load.',
    unreadable: 'The screenshots could not be measured.',
    bot_challenge: 'The site showed a bot check in place of the page. Do not try to get past it.',
    sign_in_wall: 'The page asks for a sign-in, and the camera has no accounts.',
};
export const isOver = ({ status }) => status === 'done' || status === 'failed';
const REFUSALS = {
    invalid_url: ['unsafe_url', 'tac.so checks public pages by name, like https://example.com. It takes no port and no bare IP address.'],
    audit_limit: ['quota', 'This network has used its free page checks for the hour.'],
    audit_full: ['quota', 'Today’s free page checks are all taken.'],
    audit_busy: ['unavailable', 'Other pages are in front of the camera already.'],
    audit_closed: ['unavailable', 'Free page checks are closed for the moment.'],
    camera_offline: ['unavailable', 'The camera of tac.so is off at the moment. Nothing was counted.'],
    no_audit: ['not_found', 'This page check is no longer there.'],
    audit_over: ['not_found', 'This page check is over. Results are deleted after a day.'],
};
function answer(result, origin) {
    if (result.status === 200 || result.status === 202) {
        const body = parseJsonBody(result, origin);
        if (!isRecord(body))
            throw bad('page check');
        return body;
    }
    let code;
    try {
        const body = parseJsonBody(result, origin);
        code = isRecord(body) ? body.code : undefined;
    }
    catch { }
    const { status, retryAfter } = result, known = typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
    const wait = retryAfter ? ` Try again in ${later(retryAfter)}.` : '';
    if (known)
        throw new AgentKitError(known[0], known[1] + wait, status, retryAfter);
    if (status === 429 || status >= 500)
        throw new AgentKitError('unavailable', `${origin} can’t check pages right now (${status}).${wait || ' Try again later.'}`, status, retryAfter);
    if (status === 404)
        throw new AgentKitError('unavailable', `${origin} has no page checks.`, status);
    throw new AgentKitError('upstream', `${origin} didn’t accept the request (${status}).`, status);
}
function checkedUrl(value, asked, allowLocal) {
    if (typeof value !== 'string')
        return asked;
    try {
        const url = checkPublicTarget(value, allowLocal), site = (each) => new URL(each).host.replace(/\.(?=$|:)/, '');
        return site(url) === site(asked) ? url : asked;
    }
    catch {
        return asked;
    }
}
function parseCheck(value, { asked, origin, reused, allowLocal }) {
    const id = match(value.id, 'page check id', ID), status = STATUSES.find(each => each === value.status), { pass } = value;
    if (!status || !Array.isArray(value.screens) || value.screens.length > DEVICES.length)
        throw bad('page check');
    const result_url = `${origin}/audit/${id}`;
    const screens = value.screens.map((screen) => {
        const device = isRecord(screen) ? DEVICES.find(each => each === screen.device) : undefined;
        if (!isRecord(screen) || !device)
            throw bad('page check screen');
        return { id: match(screen.id, 'screen id', ID), device, width: whole(screen.width, 'screen width'), height: whole(screen.height, 'screen height'), image: `${result_url}/${device}.png` };
    });
    const done = status === 'done';
    if (done && (!isRecord(pass) || !Array.isArray(pass.findings) || pass.findings.length > 5 || typeof pass.lines !== 'number' || !Number.isSafeInteger(pass.lines) || pass.lines < 0))
        throw bad('page check result');
    const found = done ? pass : undefined;
    const trouble = status !== 'failed' ? null : typeof value.trouble === 'string' && Object.hasOwn(TROUBLES, value.trouble) ? value.trouble : 'capture_failed';
    return {
        id, url: checkedUrl(value.url, asked, allowLocal), reused, status, trouble, reason: trouble && TROUBLES[trouble], result_url, created_at: time(value.created_at), expires_at: time(value.expires_at), screens,
        lines_read: found?.lines ?? null, findings: found?.findings.map(parseFindingText) ?? [],
    };
}
export async function checkPage(input, { edgeUrl, allowLocal, again = false, timeoutMs = AUDIT.timeoutMs, now = Date.now, sleep = sleepFor, ...options }) {
    const origin = resolveEdgeUrl(edgeUrl, allowLocal), url = checkPublicTarget(input, allowLocal), deadline = now() + timeoutMs;
    const http = { ...options, timeoutMs: AUDIT.requestMs, maxBytes: AUDIT.maxBytes }, headers = { Accept: 'application/json' };
    const started = await boundedRequest(origin + AUDIT_PATH, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ url, ...(again ? { again } : {}) }),
    }, http);
    const facts = { asked: url, origin, reused: started.status === 200, allowLocal };
    let check = parseCheck(answer(started, origin), facts);
    while (!isOver(check) && deadline - now() > AUDIT.intervalMs) {
        await sleep(AUDIT.intervalMs, options.signal);
        const left = deadline - now();
        if (left <= 0)
            break;
        try {
            check = parseCheck(answer(await boundedRequest(`${origin}${AUDIT_PATH}/${check.id}`, { method: 'GET', headers }, { ...http, timeoutMs: Math.min(AUDIT.requestMs, left) }), origin), facts);
        }
        catch (error) {
            if (asAgentKitError(error).code !== 'timeout' || options.signal?.aborted || left >= AUDIT.requestMs)
                throw error;
            break;
        }
    }
    return check;
}
