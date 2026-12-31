import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { parseGeometry } from './artifact.js';
import { BLOCK_INPUT, blockSpot, text } from './engine.js';
import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { assertCollection, ROUND_ID } from './url-policy.js';
import { voiceField } from './voices.js';
const MIB = 1024 * 1024;
export const WALKTHROUGH_LIMITS = {
    stops: 20, text: 1000, pictures: 4, pictureBytes: 10 * MIB, documentBytes: 128 * 1024, totalBytes: 16 * MIB, recordingBytes: 2 * MIB, recordingMs: 60_000, minRecordingMs: 100, name: 40, stopsFileBytes: 256 * 1024,
};
export const REVIEW_SCREENS = 2;
export const sizeText = (bytes) => (bytes < MIB ? `${bytes / 1024} KiB` : `${bytes / MIB} MiB`);
const CAPTURED_PICTURES = 2;
export const DEVICES = ['desktop', 'phone'];
const usage = (message) => new AgentKitError('usage', message);
const STOP_FIELDS = ['screen', 'screen_id', 'geometry', 'text', 'audio', 'audio_ms'];
function place(value, what) {
    if (isRecord(value) && value.kind === 'drawing')
        throw usage(`${what} is a pin, a region or a block. Drawings are not for stops.`);
    if (isRecord(value) && value.kind === 'block')
        return blockSpot(value, what);
    let parsed = null;
    try {
        parsed = parseGeometry(isRecord(value) && value.kind === 'region' && isRecord(value.rect) ? { kind: 'region', ...value.rect } : value);
    }
    catch { }
    if (parsed?.kind !== 'pin' && parsed?.kind !== 'region')
        throw usage(`${what} is a pin or region inside the picture, in fractions of it from 0 to 1, or a block of a document.`);
    return parsed;
}
export function readStops(input, { screens = WALKTHROUGH_LIMITS.pictures, documents, ids = true } = {}) {
    const list = isRecord(input) ? input.stops : input;
    if (!Array.isArray(list))
        throw usage('Stops are a JSON list, or an object with a "stops" list.');
    if (list.length < 1 || list.length > WALKTHROUGH_LIMITS.stops)
        throw usage(`A walkthrough has 1 to ${WALKTHROUGH_LIMITS.stops} stops.`);
    return list.map((raw, i) => {
        const at = (field) => `stops[${i}].${field}`;
        if (!isRecord(raw))
            throw usage(`stops[${i}] must be an object.`);
        if (!Object.keys(raw).every(key => STOP_FIELDS.includes(key)))
            throw usage(`stops[${i}] has a field that stops do not have. They take ${STOP_FIELDS.join(', ')}.`);
        const { screen, screen_id, audio, audio_ms } = raw;
        if (screen_id !== undefined) {
            if (!ids)
                throw usage(`${at('screen_id')} is for a round that has its pictures already. Use screen, the number of the picture or document.`);
            if (screen !== undefined)
                throw usage(`${at('screen_id')} and screen both name the picture. Use one.`);
            if (typeof screen_id !== 'string' || !ROUND_ID.test(screen_id))
                throw usage(`${at('screen_id')} must be a screen id from rounds inspect.`);
        }
        if (screen !== undefined && (typeof screen !== 'number' || !Number.isSafeInteger(screen) || screen < 1 || screen > screens))
            throw usage(`${at('screen')} is the number of a picture or document, from 1 to ${screens}.`);
        const number = typeof screen === 'number' ? screen : 1, geometry = place(raw.geometry, at('geometry'));
        const onDocument = documents === undefined ? undefined : number <= documents;
        if (onDocument !== undefined && onDocument !== (geometry.kind === 'block')) {
            throw usage(`${at('geometry')} is a ${geometry.kind}, but screen ${number} is a ${onDocument ? 'document, where only a block goes' : 'picture, where only a pin or region goes'}. Documents are numbered first, then pictures.`);
        }
        const stop = { ...(typeof screen_id === 'string' ? { screen_id } : { screen: number }), geometry, text: text(raw.text, at('text'), WALKTHROUGH_LIMITS.text) };
        if (audio === undefined && audio_ms === undefined)
            return stop;
        if (audio === undefined || audio_ms === undefined)
            throw usage(`${at(audio === undefined ? 'audio' : 'audio_ms')} is missing. A recording needs its path in audio and its length in audio_ms.`);
        if (typeof audio !== 'string')
            throw usage(`${at('audio')} must be a path.`);
        if (typeof audio_ms !== 'number' || !Number.isSafeInteger(audio_ms) || audio_ms < WALKTHROUGH_LIMITS.minRecordingMs || audio_ms > WALKTHROUGH_LIMITS.recordingMs) {
            throw usage(`${at('audio_ms')} is a whole number from ${WALKTHROUGH_LIMITS.minRecordingMs} to ${WALKTHROUGH_LIMITS.recordingMs}.`);
        }
        return { ...stop, audio, audio_ms };
    });
}
const words = (description, maxLength) => ({ type: 'string', description, minLength: 1, maxLength });
const fraction = { type: 'number', minimum: 0, maximum: 1 };
export const STOPS_INPUT = {
    type: 'array', minItems: 1, maxItems: WALKTHROUGH_LIMITS.stops, description: 'The stops, in the order they play. Most important first.',
    items: {
        type: 'object', additionalProperties: false, required: ['geometry', 'text'],
        properties: {
            screen: { type: 'integer', minimum: 1, maximum: WALKTHROUGH_LIMITS.pictures, description: 'Number of the screen, from 1: first the documents of markdown in their order, then the pictures of images in theirs. For a captured url, 1 is desktop and 2 is phone. Left out, it is 1.' },
            screen_id: words('With round_id only: the screen id from tac_get_round_screens, in place of screen.', 64),
            geometry: {
                type: 'object',
                description: 'The exact spot. On a picture, as fractions of its width and height from the top left: kind "pin" with point { x, y }, or kind "region" with x, y, width, height. ' +
                    'On a document: kind "block". Give the exact words in quote; block_id is optional, the server resolves it.',
                required: ['kind'],
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', enum: ['pin', 'region', 'block'] },
                    point: { type: 'object', properties: { x: fraction, y: fraction }, required: ['x', 'y'], additionalProperties: false },
                    x: fraction,
                    y: fraction,
                    width: fraction,
                    height: fraction,
                    ...BLOCK_INPUT,
                },
            },
            text: words('What the owner hears and reads here. One or two short sentences.', WALKTHROUGH_LIMITS.text),
            audio: words('Path of a recording of the text on this computer, MP4 or WebM, up to 2 MiB. Leave out if you have none.', 4096),
            audio_ms: { type: 'integer', minimum: WALKTHROUGH_LIMITS.minRecordingMs, maximum: WALKTHROUGH_LIMITS.recordingMs, description: 'Length of that recording in milliseconds. Goes with audio.' },
        },
    },
};
const starts = (bytes, magic, from = 0) => magic.every((byte, i) => bytes[from + i] === byte);
export function imageType(bytes) {
    return starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? 'image/png' : starts(bytes, [0xff, 0xd8, 0xff]) ? 'image/jpeg' : null;
}
export function audioType(bytes) {
    return starts(bytes, [0x66, 0x74, 0x79, 0x70], 4) ? 'audio/mp4' : starts(bytes, [0x1a, 0x45, 0xdf, 0xa3]) ? 'audio/webm' : null;
}
export function documentText(bytes) {
    try {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        return text.trim() && !text.includes('\0') ? text : null;
    }
    catch {
        return null;
    }
}
const fileName = (file) => path.basename(file).slice(0, WALKTHROUGH_LIMITS.name).replace(/[\ud800-\udbff]$/, '').trim();
function checkFile(stats, what, maxBytes) {
    if (stats.isSymbolicLink())
        throw usage(`${what} is a link. Name the file it points to.`);
    if (!stats.isFile())
        throw usage(`${what} must be a regular file.`);
    if (stats.size === 0n)
        throw usage(`${what} is empty.`);
    if (stats.size > maxBytes)
        throw usage(`${what} is over ${sizeText(maxBytes)}.`);
}
export async function readLocal(input, what, maxBytes) {
    if (!input.trim())
        throw usage(`${what} needs a path.`);
    if (/^\s*(?:[a-z][a-z0-9+.-]+:|[\\/]{2})/i.test(input))
        throw usage(`${what} is a path on this computer, not an address.`);
    if (input.includes('\0'))
        throw usage(`${what} is not a path.`);
    const file = path.resolve(input);
    try {
        const named = await lstat(file, { bigint: true });
        checkFile(named, what, maxBytes);
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const opened = await handle.stat({ bigint: true });
            checkFile(opened, what, maxBytes);
            const same = opened.ino === named.ino && (process.platform === 'win32' || opened.dev === named.dev);
            const size = Number(opened.size), bytes = new Uint8Array(size + 1);
            let read = 0;
            while (same && read < bytes.length) {
                const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
                if (!bytesRead)
                    break;
                read += bytesRead;
            }
            if (read !== size)
                throw usage(`${what} changed while it was read. Try again.`);
            return bytes.subarray(0, size);
        }
        finally {
            await handle.close();
        }
    }
    catch (error) {
        if (error instanceof AgentKitError)
            throw error;
        throw usage(error.code === 'ENOENT' ? `${what} does not exist.` : `${what} could not be read.`);
    }
}
async function readFiles(documents, images, drafts, names) {
    const screens = [], stops = [], recordings = [];
    let left = WALKTHROUGH_LIMITS.totalBytes;
    const read = async (file, what, maxBytes, type, kinds) => {
        const bytes = await readLocal(file, what, maxBytes);
        const mime = type(bytes);
        if (!mime)
            throw usage(`${what} is not ${kinds}.`);
        if ((left -= bytes.length) < 0)
            throw usage(`The files are over ${WALKTHROUGH_LIMITS.totalBytes / MIB} MiB together.`);
        return { bytes, mime };
    };
    for (const [i, { path: file, name = fileName(file) }] of documents.entries()) {
        screens.push({ ...await read(file, names.document(i), WALKTHROUGH_LIMITS.documentBytes, bytes => (documentText(bytes) === null ? null : 'text/markdown'), 'a document: UTF-8 text with something in it'), ...(name ? { name } : {}) });
    }
    for (const [i, { path: file, name, device }] of images.entries()) {
        screens.push({ ...await read(file, names.image(i), WALKTHROUGH_LIMITS.pictureBytes, imageType, 'a PNG or JPEG picture'), ...(name === undefined ? {} : { name }), ...(device === undefined ? {} : { device }) });
    }
    for (const [i, { audio, ...stop }] of drafts.entries()) {
        stops.push(stop);
        if (audio !== undefined)
            recordings.push({ stop: i + 1, ...await read(audio, `stops[${i}].audio`, WALKTHROUGH_LIMITS.recordingBytes, audioType, 'an MP4 or WebM recording') });
    }
    return { screens, stops, recordings };
}
export async function planWalkthrough({ images, markdown, url, round, title, collection, stops: input, voice }, names) {
    const files = images ?? markdown, documents = markdown?.length ?? 0, count = documents + (images?.length ?? 0);
    if ([files, url, round].filter(each => each !== undefined).length !== 1)
        throw usage(`A walkthrough takes exactly one of ${names.images}, ${names.url} and ${names.round}. ${names.markdown} can stand in for ${names.images} or go with it.`);
    if (files && (count < 1 || count > WALKTHROUGH_LIMITS.pictures))
        throw usage(`${names.images} takes 1 to ${WALKTHROUGH_LIMITS.pictures} pictures, and the documents of ${names.markdown} count as pictures.`);
    if (round !== undefined && title !== undefined)
        throw usage(`${names.title} is for a new walkthrough. This round has its title already.`);
    if (round !== undefined && collection !== undefined)
        throw usage(`${names.collection} is for a new walkthrough. This round has its collection already.`);
    if (collection !== undefined)
        assertCollection(collection);
    if (input === undefined && url === undefined)
        throw usage(`${names.stops} is missing. Only ${names.url} works without it.`);
    const spoken = voiceField(voice);
    if (input === undefined && voice !== undefined)
        throw usage(`${names.voice} goes with ${names.stops}. Leave it out now, and give it when you add the stops.`);
    const drafts = input === undefined ? undefined : readStops(input, files ? { screens: count, documents, ids: false } : url === undefined ? {} : { screens: CAPTURED_PICTURES, documents: 0, ids: false });
    const { screens, stops, recordings } = await readFiles(markdown ?? [], images ?? [], drafts ?? [], names);
    return {
        source: url !== undefined ? { kind: 'url', url } : round !== undefined ? { kind: 'round', round } : { kind: 'files', screens },
        ...(title === undefined ? {} : { title }), ...(collection === undefined ? {} : { collection }), ...(drafts ? { stops } : {}), recordings, ...spoken,
    };
}
export async function readScreens({ markdown = [], images = [] }, names) {
    const count = markdown.length + images.length;
    if (count < 1 || count > REVIEW_SCREENS)
        throw usage(`A review takes 1 to ${REVIEW_SCREENS} screens, ${names.markdown} and ${names.images} together.`);
    return (await readFiles(markdown, images, [], names)).screens;
}
export async function sendWalkthrough(edge, { source, title, collection, stops, recordings, voice }, { timeoutMs, signal }) {
    if (source.kind === 'url') {
        const { round, published } = stops
            ? await edge.captureWalkthrough(source.url, { title, collection, stops, recordings, voice, timeoutMs, signal })
            : { round: await edge.capture(source.url, title, signal, { walkthrough: true, collection }), published: undefined };
        return published ? { status: 'published', ...published } : { status: 'capturing', round_id: round.id, version: round.version ?? 1, mode: 'walkthrough', url: round.url, ...(round.collection ? { collection: round.collection } : {}) };
    }
    if (source.kind === 'files')
        return { status: 'published', ...await edge.publishWalkthrough({ title, collection, screens: source.screens, stops: stops ?? [], recordings, voice }, signal) };
    const { round } = await edge.roundDetail(source.round, signal);
    return { status: 'published', ...await edge.addStops(round.id, round.version ?? 1, stops ?? [], recordings, signal, { voice }) };
}
