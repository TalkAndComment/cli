import { isRecord } from './http.js';
import { ROUND_ID } from './url-policy.js';
export const anchorMaxMs = 86_400_000;
export const AUDIO_DURATION_MAX_MS = 14_400_000;
const TITLE_MAX_CHARS = 1200;
export function secondsOf(raw) {
    if (!raw || raw.length > 12)
        return null;
    const units = /^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(raw);
    const parts = /^(?:(\d{1,2}):)?(\d{1,4}):([0-5]\d)$/.exec(raw);
    const found = parts ?? units;
    if (!found)
        return null;
    const [, h, m, s] = found;
    const total = Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
    return total * 1000 <= anchorMaxMs ? total : null;
}
const providers = {
    spotify: {
        hosts: ['open.spotify.com'],
        label: 'Spotify episode',
        id: /^[A-Za-z0-9]{22}$/,
        read: (path, query) => [/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?episode\/([^/]+)\/?$/.exec(path)?.[1], query('t')],
        address: id => `https://open.spotify.com/episode/${id}`,
        at: (address, s) => `${address}?t=${s}`,
    },
    youtube: {
        hosts: ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'],
        label: 'YouTube video',
        id: /^[A-Za-z0-9_-]{11}$/,
        read: (path, query) => [path === '/watch' ? query('v') ?? undefined : /^\/(?:(?:shorts|live)\/)?([^/]+)\/?$/.exec(path)?.[1], query('t') ?? query('start')],
        address: id => `https://www.youtube.com/watch?v=${id}`,
        at: (address, s) => `${address}&t=${s}s`,
    },
    apple_podcasts: {
        hosts: ['podcasts.apple.com'],
        label: 'Apple Podcasts episode',
        id: /^[a-z]{2}-\d{1,12}-\d{1,15}$/,
        read: (path, query) => {
            const [, country, show] = /^\/([a-z]{2})\/podcast\/(?:[^/]{1,300}\/)?id(\d+)\/?$/.exec(path) ?? [];
            const episode = query('i');
            return [show && episode ? `${country}-${show}-${episode}` : undefined, query('t')];
        },
        address: id => {
            const [country, show, episode] = id.split('-');
            return `https://podcasts.apple.com/${country}/podcast/id${show}?i=${episode}`;
        },
        at: (address, s) => `${address}&t=${s}`,
    },
    overcast: {
        hosts: ['overcast.fm'],
        label: 'Overcast episode',
        id: /^[A-Za-z0-9_-]{5,24}$/,
        read: path => {
            const [, id, time] = /^\/\+([^/]+)(?:\/([\d:]+))?\/?$/.exec(path) ?? [];
            return [id, time ?? null];
        },
        address: id => `https://overcast.fm/+${id}`,
        at: (address, s) => `${address}/${timecode(s * 1000)}`,
    },
    pocket_casts: {
        hosts: ['pca.st'],
        label: 'Pocket Casts episode',
        id: /^(?:[A-Za-z0-9]{6,12}|episode-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/,
        read: (path, query) => {
            const [, long, short] = /^\/(?:episode\/([^/]+)|([^/]+))\/?$/.exec(path) ?? [];
            return [long ? `episode-${long}` : short, query('t')];
        },
        address: id => `https://pca.st/${id.replace(/^episode-/, 'episode/')}`,
        at: (address, s) => `${address}?t=${s}`,
    },
};
export const mediaProviders = Object.keys(providers);
export function providerLabel(provider) {
    return providers[provider].label;
}
export const isMedia = (value) => {
    if (!isRecord(value))
        return false;
    const { provider, media_id } = value;
    if (typeof provider !== 'string' || !Object.hasOwn(providers, provider))
        return false;
    return typeof media_id === 'string' && providers[provider].id.test(media_id);
};
export function parseMedia(raw) {
    const [, host, path, search = ''] = typeof raw === 'string' && raw.length <= 2048 ? /^https:\/\/([a-z0-9.-]+)(\/[!-~]*?)(?:\?([!-~]*?))?(?:#[!-~]*)?$/i.exec(raw) ?? [] : [];
    if (!host || !path || /[\\?#]/.test(path))
        return null;
    const provider = mediaProviders.find(name => providers[name].hosts.includes(host.toLowerCase()));
    if (!provider)
        return null;
    const all = new URLSearchParams(search);
    const query = (name) => (all.getAll(name).length === 1 ? all.get(name) : null);
    const [media_id, time] = providers[provider].read(path, query);
    const found = { provider, media_id };
    const seconds = secondsOf(time);
    return isMedia(found) ? { ...found, t_ms: seconds === null ? null : seconds * 1000 } : null;
}
export function mediaLink(media, t_ms = null) {
    if (!isMedia(media))
        throw new TypeError('Not a media identity');
    const { address, at } = providers[media.provider];
    const plain = address(media.media_id);
    const seconds = Math.floor((t_ms ?? 0) / 1000);
    return seconds > 0 ? at(plain, seconds) : plain;
}
export function timecode(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const two = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
export const paddedTimecode = (ms) => timecode(ms).replace(/^(\d):(\d\d)$/, '0$1:$2');
const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]/gu;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const wellFormed = (value) => value.replace(LONE_SURROGATE, '\uFFFD');
export function sanitizeOneLine(value, maxLen = TITLE_MAX_CHARS) {
    if (typeof value !== 'string' || value.length > maxLen)
        return null;
    const cleaned = wellFormed(value).replace(INVISIBLE, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
    return cleaned || null;
}
function isIntInRange(value, min, max) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
export function parseRoundMedia(value) {
    if (!isRecord(value))
        return null;
    if (typeof value.id !== 'string' || !ROUND_ID.test(value.id))
        return null;
    if (typeof value.revision_id !== 'string' || !ROUND_ID.test(value.revision_id))
        return null;
    if (value.source === 'hosted') {
        if (!isIntInRange(value.duration_ms, 100, AUDIO_DURATION_MAX_MS))
            return null;
        return {
            id: value.id,
            revision_id: value.revision_id,
            source: 'hosted',
            duration_ms: value.duration_ms,
        };
    }
    if (value.source === 'media_link') {
        const provider = value.provider;
        const mediaId = value.media_id;
        if (typeof provider !== 'string' || !Object.hasOwn(providers, provider))
            return null;
        const spec = providers[provider];
        if (typeof mediaId !== 'string' || !spec.id.test(mediaId))
            return null;
        let anchor_t_ms;
        if (value.anchor_t_ms === null || value.anchor_t_ms === undefined) {
            anchor_t_ms = null;
        }
        else if (isIntInRange(value.anchor_t_ms, 0, anchorMaxMs)) {
            anchor_t_ms = value.anchor_t_ms;
        }
        else {
            return null;
        }
        if (value.title !== null && value.title !== undefined && typeof value.title !== 'string')
            return null;
        if (value.show_title !== null && value.show_title !== undefined && typeof value.show_title !== 'string')
            return null;
        const title = value.title === null || value.title === undefined ? null : sanitizeOneLine(value.title);
        const show_title = value.show_title === null || value.show_title === undefined ? null : sanitizeOneLine(value.show_title);
        let duration_ms;
        if (value.duration_ms === null || value.duration_ms === undefined) {
            duration_ms = null;
        }
        else if (isIntInRange(value.duration_ms, 1, anchorMaxMs)) {
            duration_ms = value.duration_ms;
        }
        else {
            return null;
        }
        const identity = { provider: provider, media_id: mediaId };
        return {
            id: value.id,
            revision_id: value.revision_id,
            source: 'media_link',
            provider: identity.provider,
            media_id: identity.media_id,
            url: mediaLink(identity, anchor_t_ms),
            anchor_t_ms,
            title,
            show_title,
            duration_ms,
        };
    }
    return null;
}
export function parseTime(value, media) {
    if (!isRecord(value))
        return null;
    if (typeof value.screen_id !== 'string' || !ROUND_ID.test(value.screen_id))
        return null;
    if (typeof value.revision_id !== 'string' || !ROUND_ID.test(value.revision_id))
        return null;
    const rec = media.find(item => item.id === value.screen_id && item.revision_id === value.revision_id);
    if (!rec)
        return null;
    const limit = rec.source === 'hosted' ? rec.duration_ms : anchorMaxMs;
    if (typeof value.t_ms !== 'number' || !Number.isSafeInteger(value.t_ms))
        return null;
    if (value.t_ms < 0)
        return null;
    if (value.t_ms > limit)
        return null;
    const t_ms = value.t_ms;
    let end_ms;
    if (Object.hasOwn(value, 'end_ms') && value.end_ms !== undefined) {
        if (!isIntInRange(value.end_ms, t_ms + 1, limit))
            return null;
        end_ms = value.end_ms;
    }
    return {
        screen_id: rec.id,
        t_ms,
        ...(end_ms !== undefined ? { end_ms } : {}),
    };
}
