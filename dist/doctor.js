import { EDGE_PATHS, EdgeClient, PERSONAL_KEY } from './edge-client.js';
import { AgentKitError, asAgentKitError, EXIT } from './errors.js';
import { boundedRequest } from './http.js';
const TIERS = { free: 'Free', teacher_plus: 'Plus', teacher_pro: 'Pro' };
export const planName = (tier) => (tier !== null && Object.hasOwn(TIERS, tier) ? TIERS[tier] : tier) ?? 'unknown plan';
export const roundsText = (limit) => limit === null ? 'unlimited active rounds' : limit === undefined ? 'round limit not stated' : `${limit} active rounds`;
const pass = (name, detail) => ({ name, ok: true, detail, exit_code: EXIT.ok });
const fail = (name, error) => {
    const failure = asAgentKitError(error);
    return { name, ok: false, detail: failure.message, code: failure.code, exit_code: failure.exitCode };
};
export function nodeSupported(version) {
    const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map(Number);
    return major > 20 || (major === 20 && minor >= 3);
}
async function probeEdge(options) {
    const result = await boundedRequest(`${options.edgeUrl}${EDGE_PATHS.rounds}`, { method: 'GET', headers: { Accept: 'application/json' } }, { fetch: options.fetch, timeoutMs: options.timeoutMs ?? 15_000, maxBytes: 64 * 1024, signal: options.signal, debug: options.debug });
    if (result.status === 401 && result.contentType.includes('json'))
        return pass('edge', `${options.edgeUrl} answers and asks for a key.`);
    throw new AgentKitError(result.status >= 500 ? 'unavailable' : 'bad_response', `${options.edgeUrl} answered ${result.status}; the review API is not there.`, result.status);
}
export async function doctor(options, key, nodeVersion) {
    const checks = [
        nodeSupported(nodeVersion) ? pass('node', `Node ${nodeVersion}`) : fail('node', new AgentKitError('usage', `Node ${nodeVersion} is too old; use 20.3 or newer.`)),
    ];
    let client = null;
    try {
        const { apiKey, source } = await key();
        client = new EdgeClient({ ...options, apiKey });
        if (apiKey && PERSONAL_KEY.test(apiKey))
            checks.push(pass('key', source === 'login' ? 'Saved by talkandcomment login.' : 'Read from TAC_API_KEY.'));
    }
    catch (error) {
        checks.push(fail('key', error));
    }
    let admitted = false;
    if (client) {
        try {
            const who = await client.identity();
            const plan = `${planName(who.tier)}, ${roundsText(who.rounds_active)}`;
            if (!who.agent_kit && !who.alpha) {
                checks.push(fail('account', new AgentKitError('forbidden', `${plan}. Agent Kit needs Pro (https://talkandcomment.com/pricing) and a tac.so alpha seat (run: talkandcomment queue join or https://tac.so/queue).`)));
            }
            else if (!who.agent_kit) {
                checks.push(fail('account', new AgentKitError('forbidden', `${plan}. Agent Kit needs Pro: https://talkandcomment.com/pricing`)));
            }
            else if (!who.alpha) {
                checks.push(fail('account', new AgentKitError('forbidden', `${plan}. This account has no seat in the tac.so private alpha. Join the line: talkandcomment queue join (or https://tac.so/queue).`)));
            }
            else {
                checks.push(pass('account', plan));
            }
            admitted = who.agent_kit && who.alpha;
        }
        catch (error) {
            checks.push(fail('account', error));
        }
    }
    try {
        if (client && admitted) {
            const rounds = await client.rounds();
            const open = rounds.filter(round => round.status !== 'closed').length;
            checks.push(pass('edge', `${options.edgeUrl} answers: ${rounds.length} rounds, ${open} open.`));
        }
        else {
            checks.push(await probeEdge(options));
        }
    }
    catch (error) {
        checks.push(fail('edge', error));
    }
    return checks;
}
