export const POINTER_TELEMETRY_VERSION = 1;
export const MAX_POINTER_TELEMETRY_BYTES = 20 * 1024;
export const MAX_ELEMENT_TEXT_CHARS = 64;
export const MAX_SELECTOR_CHARS = 160;
const SELECTOR_SEGMENT = String.raw `(?:\*|[a-z][a-z0-9-]*)(?:\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,2}(?::nth-of-type\([1-9]\d{0,6}\))?`;
export const SELECTOR_GRAMMAR = new RegExp(String.raw `^(?:#[A-Za-z][A-Za-z0-9_-]{0,63}|${SELECTOR_SEGMENT})(?: > ${SELECTOR_SEGMENT}){0,3}$`);
export const POINTER_EVENT_KINDS = Object.freeze([
    'move',
    'click',
    'hover',
    'scroll',
]);
export function serializedBytes(value) {
    const json = JSON.stringify(value);
    let bytes = 0;
    for (let i = 0; i < json.length; i++) {
        const code = json.charCodeAt(i);
        if (code < 0x80)
            bytes += 1;
        else if (code < 0x800)
            bytes += 2;
        else if (code >= 0xd800 &&
            code <= 0xdbff &&
            i + 1 < json.length &&
            (json.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            bytes += 4;
            i++;
        }
        else
            bytes += 3;
    }
    return bytes;
}
const TOP_KEYS = { version: true, viewport: true, duration_ms: true, events: true };
const VIEWPORT_KEYS = { w: true, h: true, dpr: true };
const EVENT_KEYS = {
    t_ms: true,
    x: true,
    y: true,
    scroll_y: true,
    kind: true,
    selector: true,
    element_text: true,
    bbox: true,
};
const BBOX_KEYS = { x: true, y: true, w: true, h: true };
const KINDS = {
    move: true,
    click: true,
    hover: true,
    scroll: true,
};
const MIN_EVENT_BYTES = 49;
function fail(message) {
    throw new TypeError(`invalid pointer telemetry: ${message}`);
}
function describeKey(key) {
    if (typeof key === 'symbol')
        return 'symbol';
    return JSON.stringify(key.length > 32 ? `${key.slice(0, 32)}…` : key);
}
function ownFields(value, path, allowed) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        fail(`${path} must be an object`);
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
        fail(`${path} must be a plain object`);
    const fields = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== 'string' || !Object.hasOwn(allowed, key)) {
            fail(`${path} has unknown key ${describeKey(key)}`);
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor === undefined || !('value' in descriptor)) {
            fail(`${path}.${key} must be a data property`);
        }
        fields[key] = descriptor.value;
    }
    return fields;
}
function nonNegative(fields, key, path) {
    const value = fields[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        fail(`${path}.${key} must be a finite non-negative number`);
    }
    return value;
}
function boundedText(fields, key, path, max) {
    const value = fields[key];
    if (typeof value !== 'string' || value.length === 0 || value.length > max) {
        fail(`${path}.${key} must be a string of 1-${max} chars`);
    }
    return value;
}
function isKind(value) {
    return typeof value === 'string' && Object.hasOwn(KINDS, value);
}
export function parsePointerTelemetry(value) {
    const top = ownFields(value, 'telemetry', TOP_KEYS);
    if (top.version !== POINTER_TELEMETRY_VERSION)
        fail('unsupported version');
    const rawViewport = ownFields(top.viewport, 'viewport', VIEWPORT_KEYS);
    const dpr = nonNegative(rawViewport, 'dpr', 'viewport');
    if (dpr === 0)
        fail('viewport.dpr must be positive');
    const viewport = {
        w: nonNegative(rawViewport, 'w', 'viewport'),
        h: nonNegative(rawViewport, 'h', 'viewport'),
        dpr,
    };
    const duration_ms = nonNegative(top, 'duration_ms', 'telemetry');
    const rawEvents = top.events;
    if (!Array.isArray(rawEvents))
        fail('events must be an array');
    if (rawEvents.length * (MIN_EVENT_BYTES + 1) - 1 > MAX_POINTER_TELEMETRY_BYTES) {
        fail(`exceeds ${MAX_POINTER_TELEMETRY_BYTES} bytes`);
    }
    const events = [];
    let previous = 0;
    for (let i = 0; i < rawEvents.length; i++) {
        const path = `events[${i}]`;
        const fields = ownFields(rawEvents[i], path, EVENT_KEYS);
        const t_ms = nonNegative(fields, 't_ms', path);
        if (t_ms < previous)
            fail(`${path}.t_ms decreases`);
        if (t_ms > duration_ms)
            fail(`${path}.t_ms exceeds duration_ms`);
        previous = t_ms;
        const kind = fields.kind;
        if (!isKind(kind))
            fail(`${path}.kind is unknown`);
        const event = {
            t_ms,
            x: nonNegative(fields, 'x', path),
            y: nonNegative(fields, 'y', path),
            scroll_y: nonNegative(fields, 'scroll_y', path),
            kind,
        };
        if ('selector' in fields) {
            const selector = boundedText(fields, 'selector', path, MAX_SELECTOR_CHARS);
            if (!SELECTOR_GRAMMAR.test(selector))
                fail(`${path}.selector is outside the collector grammar`);
            event.selector = selector;
        }
        if ('element_text' in fields) {
            event.element_text = boundedText(fields, 'element_text', path, MAX_ELEMENT_TEXT_CHARS);
        }
        if ('bbox' in fields) {
            const bboxPath = `${path}.bbox`;
            const rawBox = ownFields(fields.bbox, bboxPath, BBOX_KEYS);
            event.bbox = {
                x: nonNegative(rawBox, 'x', bboxPath),
                y: nonNegative(rawBox, 'y', bboxPath),
                w: nonNegative(rawBox, 'w', bboxPath),
                h: nonNegative(rawBox, 'h', bboxPath),
            };
        }
        events.push(event);
    }
    const telemetry = {
        version: POINTER_TELEMETRY_VERSION,
        viewport,
        duration_ms,
        events,
    };
    if (serializedBytes(telemetry) > MAX_POINTER_TELEMETRY_BYTES) {
        fail(`exceeds ${MAX_POINTER_TELEMETRY_BYTES} bytes`);
    }
    return telemetry;
}
