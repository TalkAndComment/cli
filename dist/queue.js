import { createHash } from 'node:crypto';
import { AgentKitError } from './errors.js';
import { boundedRequest, isRecord, parseJsonBody } from './http.js';
import { plainText } from './untrusted.js';
import { resolveEdgeUrl } from './url-policy.js';
export const QUEUE_PATHS = { challenge: '/api/queue/challenge', join: '/api/queue/join' };
export const QUEUE_AGENTS = ['claude-code', 'cursor', 'codex', 'antigravity', 'omp', 'other'];
const EMAIL = /^[^\s@"<>()\\,;:]{1,64}@[^\s@"<>()\\,;:]{1,185}\.[^\s@"<>()\\,;:.]{2,63}$/;
const TICKET = /^(?:[a-z]{1,2}-[2-9a-hjkmnp-tv-z]{4}|[a-z2-9]{12})$/;
const INVITE = /^[a-z2-9]{16}$/;
const TOKEN = /^[a-z0-9.]{40,200}$/;
const MAX_BYTES = 64 * 1024;
export function runningAgent(env) {
    if (env.OMPCODE)
        return 'omp';
    if (env.CLAUDECODE)
        return 'claude-code';
    if (env.CURSOR_AGENT)
        return 'cursor';
    if (env.CODEX_SANDBOX || env.CODEX_CI || env.CODEX_SANDBOX_NETWORK_DISABLED)
        return 'codex';
    if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID)
        return 'antigravity';
    return undefined;
}
export function queueAgent(value) {
    const agent = QUEUE_AGENTS.find(name => name === value.trim().toLowerCase());
    if (!agent)
        throw new AgentKitError('usage', `--agent is one of ${QUEUE_AGENTS.join(', ')}.`);
    return agent;
}
function siteOrigin(value) {
    const named = /^[a-z][\w+.-]*:/i.test(value) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(value);
    let url;
    try {
        url = new URL(named ? value : `https://${value}`);
    }
    catch { }
    if (!url?.hostname || (url.protocol !== 'https:' && url.protocol !== 'http:'))
        throw new AgentKitError('usage', '--site is the address of a public site, like example.com.');
    return `https://${url.hostname}`;
}
function readRequest({ email, agent, site, ref, handle }) {
    const address = email.trim();
    if (address.length > 254 || !EMAIL.test(address))
        throw new AgentKitError('usage', 'That is not an email address.');
    const code = ref?.trim().toLowerCase();
    if (code !== undefined && !TICKET.test(code) && !INVITE.test(code))
        throw new AgentKitError('usage', '--ref is the code of a ticket, like au-47k9, or of an invite, which has 16 letters and digits.');
    if (handle !== undefined && (!handle.trim() || [...handle.trim()].length > 24))
        throw new AgentKitError('usage', '--handle has 1 to 24 characters.');
    return {
        email: address, agent_kind: agent, entry_source: 'agent_cli',
        ...(site === undefined ? {} : { site_url: siteOrigin(site.trim()) }), ...(code === undefined ? {} : { ref_code: code }), ...(handle === undefined ? {} : { handle: handle.trim() }),
    };
}
const unexpected = (what) => new AgentKitError('bad_response', `tac.so returned an unexpected ${what}.`);
export function solveChallenge(value) {
    if (!isRecord(value) || value.schema !== 'tac.queue.challenge.v1')
        throw new AgentKitError('bad_response', 'tac.so asks for a proof this version can’t solve. Update @talkandcomment/cli.');
    const { nonce, note, round, challenge_token: token } = value;
    const asked = isRecord(round) && Array.isArray(round.notes) ? round.notes.find(each => isRecord(each) && each.number === note) : undefined;
    if (typeof nonce !== 'string' || typeof token !== 'string' || !TOKEN.test(token) || !isRecord(asked) || typeof asked.from !== 'string' || typeof asked.text !== 'string')
        throw unexpected('challenge');
    return { challenge_token: token, challenge_answer: createHash('sha256').update(`${nonce}:${asked.from}:${asked.text}`).digest('hex') };
}
const REFUSED = {
    invalid_email: 'tac.so doesn’t take that email address.',
    invalid_handle: '--handle has up to 24 letters, digits, spaces, dots, hyphens or underscores, like @sam or M.K.',
    invalid_site: '--site has to be a public site.',
};
export function later(seconds) {
    const minutes = Math.ceil(seconds / 60);
    return minutes === 1 ? 'a minute' : minutes < 120 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}
function check(result, origin) {
    if (result.status === 200)
        return parseJsonBody(result, origin);
    if (result.status === 429)
        throw new AgentKitError('unavailable', `Too many tries from this network. Run it again ${result.retryAfter ? `in ${later(result.retryAfter)}` : 'later'}.`, 429);
    if (result.status === 503)
        throw new AgentKitError('unavailable', 'The queue is closed for the moment. Try again later.', 503);
    if (result.status === 404)
        throw new AgentKitError('unavailable', `${origin} has no queue.`, 404);
    let code;
    try {
        const body = parseJsonBody(result, origin);
        code = isRecord(body) ? body.code : undefined;
    }
    catch { }
    const message = typeof code === 'string' && Object.hasOwn(REFUSED, code) ? REFUSED[code] : undefined;
    if (message)
        throw new AgentKitError('usage', message, result.status);
    throw new AgentKitError('upstream', `tac.so didn’t accept the request (${result.status}).`, result.status);
}
const count = (value) => value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
export async function joinQueue(request, { edgeUrl, allowLocal, ...options }) {
    const origin = resolveEdgeUrl(edgeUrl, allowLocal), body = readRequest(request), http = { ...options, timeoutMs: 15_000, maxBytes: MAX_BYTES };
    const proof = solveChallenge(check(await boundedRequest(origin + QUEUE_PATHS.challenge, { method: 'GET', headers: { Accept: 'application/json' } }, http), origin));
    const ticket = check(await boundedRequest(origin + QUEUE_PATHS.join, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...proof }),
    }, http), origin);
    if (!isRecord(ticket))
        throw unexpected('ticket');
    const { ticket_code: code, status, rank, total, agent_kind: agent, challenge_verified: verified, referral_count: came, referral } = ticket;
    if (typeof code !== 'string' || !TICKET.test(code) || (status !== 'waiting' && status !== 'admitted' && status !== 'redeemed') || !count(rank) || !count(total) || !count(came) ||
        typeof agent !== 'string' || typeof verified !== 'boolean' || (referral !== null && referral !== 'counted' && referral !== 'not_counted' && referral !== 'invited'))
        throw unexpected('ticket');
    return { ticket_code: code, ticket_url: `${origin}/q/${code}`, referral_url: `${origin}/queue?ref=${code}`, status, rank, total, agent_kind: plainText(agent).slice(0, 20), challenge_verified: verified, referral_count: came, referral };
}
export function ticketText({ ticket_url, referral_url, status, rank, total, challenge_verified, referral_count, referral }) {
    const waits = status === 'waiting';
    return [
        waits ? `You’re ${rank === null || total === null ? '' : `#${rank} of ${total} `}in line for tac.so${challenge_verified ? ', with the proof solved' : ''}.` : 'This ticket has reached the front of the line. tac.so writes to its email address.',
        ...(referral === 'counted' ? ['The ticket you came with counted.'] : []),
        ...(referral === 'invited' ? ['The invite moved you to the front.'] : []),
        ...(referral === 'not_counted' ? ['The --ref code changed nothing. It is unknown or used up, yours or from your own network, used from your network before, or you were in line already.'] : []),
        `Ticket: ${ticket_url}`,
        ...(!waits ? [] : [`${referral_count === null || referral_count < 5 ? 'Your first 5 builders move you up about 5 places each' : 'To bring another builder'}: ${referral_url}`]),
    ].join('\n');
}
