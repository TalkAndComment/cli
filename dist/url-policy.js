import { AgentKitError } from './errors.js';
export const PRODUCTION_BASE_URL = 'https://talkandcomment.com';
export const DEFAULT_EDGE_URL = 'https://tac.so';
const NOTE_HOSTS = {
    'talkandcomment.com': PRODUCTION_BASE_URL,
    'www.talkandcomment.com': PRODUCTION_BASE_URL,
    'tac.im': PRODUCTION_BASE_URL,
    'www.tac.im': PRODUCTION_BASE_URL,
    'tac.so': PRODUCTION_BASE_URL,
    'www.tac.so': PRODUCTION_BASE_URL,
};
export const NOTE_UID = /^[A-Za-z0-9_-]{6,64}$/;
export const ROUND_ID = /^[A-Za-z0-9_-]{8,64}$/;
const NOTE_PATH = /^\/p\/([A-Za-z0-9_-]{6,64})(?:\.(?:json|md))?\/?$/;
const SHORT_NOTE_PATH = /^\/s\/([A-Za-z0-9_-]{6,64})\/?$/;
const MAX_URL_CHARS = 2048;
const unsafe = (message) => new AgentKitError('unsafe_url', message);
function parseUrl(input, what) {
    if (input.length > MAX_URL_CHARS)
        throw unsafe(`${what} is longer than ${MAX_URL_CHARS} characters.`);
    if (/[\t\n\r\\]/.test(input))
        throw unsafe(`${what} has a line break, a tab or a backslash in it.`);
    try {
        return new URL(input);
    }
    catch {
        throw unsafe(`${what} is not an absolute URL.`);
    }
}
function hostOf(url) {
    return url.hostname.toLowerCase().replace(/\.$/, '');
}
function localOrigin(url, allowLocal) {
    if (!allowLocal || (url.protocol !== 'http:' && url.protocol !== 'https:'))
        return null;
    const host = hostOf(url);
    return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host) ? url.origin : null;
}
function bareOrigin(url, what) {
    if (url.username || url.password)
        throw unsafe(`${what} must not carry credentials.`);
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash)
        throw unsafe(`${what} must be an origin without a path.`);
}
export function resolveBaseUrl(value, allowLocal = false) {
    if (!value)
        return PRODUCTION_BASE_URL;
    const url = parseUrl(value, 'TAC_BASE_URL');
    bareOrigin(url, 'TAC_BASE_URL');
    const local = localOrigin(url, allowLocal);
    if (local)
        return local;
    if (url.origin !== PRODUCTION_BASE_URL)
        throw unsafe(`TAC_BASE_URL must be ${PRODUCTION_BASE_URL}.`);
    return url.origin;
}
export function resolveEdgeUrl(value, allowLocal = false) {
    if (!value)
        return DEFAULT_EDGE_URL;
    const url = parseUrl(value, 'TAC_EDGE_URL');
    bareOrigin(url, 'TAC_EDGE_URL');
    const local = localOrigin(url, allowLocal);
    if (local)
        return local;
    const host = hostOf(url);
    if (url.protocol !== 'https:' || url.port || (host !== 'tac.so' && !host.endsWith('.tac.so'))) {
        throw unsafe('TAC_EDGE_URL must be an https origin on tac.so.');
    }
    return url.origin;
}
export function parseNoteRef(input, baseUrl, allowLocal = false) {
    const trimmed = input.trim();
    if (NOTE_UID.test(trimmed))
        return { uid: trimmed, origin: baseUrl };
    const url = parseUrl(trimmed, 'The note link');
    if (url.username || url.password)
        throw unsafe('The note link must not carry credentials.');
    const host = hostOf(url);
    const isShortHost = host === 'tac.so' || host === 'www.tac.so';
    const match = (isShortHost ? SHORT_NOTE_PATH : NOTE_PATH).exec(url.pathname);
    const local = localOrigin(url, allowLocal);
    if (local && local === baseUrl && match?.[1])
        return { uid: match[1], origin: local };
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
        throw unsafe('The note link must be an https URL.');
    const origin = Object.hasOwn(NOTE_HOSTS, host) ? NOTE_HOSTS[host] : undefined;
    if (!origin || url.port)
        throw unsafe('The note link must be on talkandcomment.com, tac.im, or tac.so.');
    if (!match?.[1])
        throw unsafe(isShortHost ? 'The note link must look like https://tac.so/s/<id>.' : 'The note link must look like https://talkandcomment.com/p/<id>.');
    return { uid: match[1], origin };
}
export function assertRoundId(value) {
    if (!ROUND_ID.test(value))
        throw new AgentKitError('usage', 'A round id is 8-64 letters, digits, "-" or "_".');
    return value;
}
export const COLLECTION = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const COLLECTION_RULE = 'A collection is 1 to 48 lowercase letters, digits and hyphens, starting with a letter or digit, like client-site. "unassigned" is taken.';
export const isCollection = (value) => typeof value === 'string' && COLLECTION.test(value) && value !== 'unassigned';
export function assertCollection(value) {
    if (!isCollection(value))
        throw new AgentKitError('usage', COLLECTION_RULE);
    return value;
}
function ipv4Blocked(octets) {
    const [a = 0, b = 0, c = 0] = octets;
    return (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0 && (c === 0 || c === 2)) ||
        (a === 192 && b === 168) ||
        (a === 192 && b === 88 && c === 99) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113));
}
function parseIpv4(host) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match)
        return null;
    const octets = match.slice(1).map(Number);
    return octets.every(n => n <= 255) ? octets : null;
}
function parseIpv6(host) {
    const [head = '', tail, extra] = host.split('::');
    if (extra !== undefined)
        return null;
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const fill = tail === undefined ? 0 : 8 - left.length - right.length;
    if (fill < 0)
        return null;
    const parts = [...left, ...Array(fill).fill('0'), ...right];
    if (parts.length !== 8 || !parts.every(p => /^[0-9a-f]{1,4}$/.test(p)))
        return null;
    return parts.map(p => parseInt(p, 16));
}
function ipv6Blocked(h) {
    const [h0 = 0, h1 = 0] = h;
    const embedded = (hi, lo) => ipv4Blocked([hi >> 8, hi & 255, lo >> 8, lo & 255]);
    if (h.slice(0, 5).every(x => x === 0) && (h[5] === 0xffff || h[5] === 0))
        return h[5] === 0 && h[6] === 0 ? true : embedded(h[6] ?? 0, h[7] ?? 0);
    if (h0 === 0x64 && h1 === 0xff9b)
        return embedded(h[6] ?? 0, h[7] ?? 0);
    if (h0 === 0x2002)
        return embedded(h1, h[2] ?? 0);
    if (h0 === 0x2001 && h1 === 0xdb8)
        return true;
    if (h0 === 0x2001 && h1 === 0)
        return true;
    return (h0 & 0xe000) !== 0x2000;
}
const PRIVATE_SUFFIXES = ['.ts.net', '.localhost', '.local', '.internal', '.intranet', '.lan', '.home.arpa', '.corp', '.test', '.invalid', '.example'];
export function checkCaptureTarget(input, allowLocal = false) {
    const url = parseUrl(input.trim(), 'The page URL');
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
        throw unsafe('Only http and https pages can be captured.');
    if (url.username || url.password)
        throw unsafe('The page URL must not carry credentials.');
    if (localOrigin(url, allowLocal))
        return url.href;
    const host = hostOf(url);
    if (host.startsWith('[')) {
        const hextets = parseIpv6(host.slice(1, -1));
        if (!hextets || ipv6Blocked(hextets))
            throw unsafe('Private, loopback and link-local addresses cannot be captured.');
        return url.href;
    }
    const ipv4 = parseIpv4(host);
    if (ipv4) {
        if (ipv4Blocked(ipv4))
            throw unsafe('Private, loopback and link-local addresses cannot be captured.');
        return url.href;
    }
    if (host === 'localhost' || !host.includes('.') || PRIVATE_SUFFIXES.some(suffix => `.${host}`.endsWith(suffix))) {
        throw unsafe('Only public hostnames can be captured.');
    }
    return url.href;
}
const SECRET_WORDS = new Set(('token accesstoken idtoken refreshtoken authtoken key apikey secret clientsecret auth authorization oauth bearer password passwd passphrase pwd ' +
    'session sessionid phpsessid jsessionid sid sig signature credential credentials code otp cookie csrf xsrf share invite jwt').split(' '));
function namesSecret(address) {
    let text = address;
    for (let layer = 0; layer < 2; layer++)
        text = text.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return [...text.matchAll(/[?&;#]([^?&;#=]+)/g)].some(([, name = '']) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).some(word => SECRET_WORDS.has(word)));
}
export function checkPublicTarget(input, allowLocal = false) {
    const url = new URL(checkCaptureTarget(input, allowLocal));
    if (namesSecret(url.href))
        throw unsafe('The page URL seems to hold a token, a key, a code or another secret, and the result of this check is public. Use an address without it.');
    url.hash = '';
    return url.href;
}
