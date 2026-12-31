export const EXIT = {
    ok: 0,
    failure: 1,
    usage: 2,
    auth: 3,
    unsafe_url: 4,
    upstream: 5,
    wait_timeout: 6,
    agent_offline: 7,
    round_closed: 8,
};
export const PRO_URL = 'https://talkandcomment.com/billing/tac?plan=pro&interval=yearly';
const LINE = 'talkandcomment queue join (or https://tac.so/queue)';
export const SEAT_HELP = `Founding Builder Pro (${PRO_URL}) unlocks tac.so right away. Free and Plus accounts can join the line: ${LINE}.`;
export const PRO_SEAT_HELP = `Pro unlocks tac.so right away, but this account's seat is not open yet. Write to support@talkandcomment.com to have it opened, or join the line: ${LINE}.`;
const EXIT_BY_CODE = {
    usage: EXIT.usage,
    missing_api_key: EXIT.auth,
    invalid_api_key: EXIT.auth,
    key_rejected: EXIT.auth,
    forbidden: EXIT.auth,
    access_required: EXIT.auth,
    unsafe_url: EXIT.unsafe_url,
    not_found: EXIT.upstream,
    too_large: EXIT.upstream,
    timeout: EXIT.upstream,
    network: EXIT.upstream,
    unexpected_redirect: EXIT.upstream,
    bad_response: EXIT.upstream,
    upstream: EXIT.upstream,
    unavailable: EXIT.upstream,
    challenged: EXIT.upstream,
    quota: EXIT.upstream,
    capture_failed: EXIT.upstream,
    wait_timeout: EXIT.wait_timeout,
    agent_offline: EXIT.agent_offline,
    stale_version: EXIT.round_closed,
    round_closed: EXIT.round_closed,
    engine_pass_exists: EXIT.round_closed,
    storage: EXIT.failure,
};
export class AgentKitError extends Error {
    code;
    status;
    retryAfter;
    exitCode;
    constructor(code, message, status, retryAfter) {
        super(message);
        this.code = code;
        this.status = status;
        this.retryAfter = retryAfter;
        this.name = 'AgentKitError';
        this.exitCode = EXIT_BY_CODE[code];
    }
}
export function asAgentKitError(error) {
    if (error instanceof AgentKitError)
        return error;
    const kind = error instanceof Error ? error.name : typeof error;
    return new AgentKitError('upstream', `Unexpected ${kind}.`);
}
