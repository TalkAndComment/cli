import { BLOCK_ID, parseBlock, parseGeometry, QUOTE_CHARS } from './artifact.js';
import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { ROUND_ID } from './url-policy.js';
export const ENGINE_SCHEMA = 'tac.engine.findings.v1';
export const EVIDENCE_LABELS = ['observed-live', 'observed-fixture', 'source-derived', 'user-report', 'illustrative', 'agent-inference'];
export const PRIORITIES = ['P1', 'P2', 'P3'];
const DISPOSITIONS = ['open', 'accepted', 'dismissed'];
export const ENGINE_LIMITS = { bytes: 64 * 1024, findings: 5, evidence: 10, line: 240, prose: 4000, evidenceLine: 1000, summary: 1000, name: 60, version: 40, points: 2000 };
const ENGINE_ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
const REF = /^[A-Z]{1,2}[1-5]$/;
const usage = (message) => new AgentKitError('usage', message);
export function text(value, what, max, required = true) {
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim()))
        throw usage(`${what} needs ${required ? 1 : 0}-${max} characters.`);
    return value.trim();
}
function choice(value, what, allowed) {
    const found = allowed.find(each => each === value);
    if (!found)
        throw usage(`${what} is one of ${allowed.join(', ')}.`);
    return found;
}
export function blockSpot({ block_id, quote }, what) {
    if (block_id === undefined && quote === undefined)
        throw usage(`${what} names a block of a document by quote, its exact words, or by block_id.`);
    if (block_id !== undefined && (typeof block_id !== 'string' || !BLOCK_ID.test(block_id)))
        throw usage(`${what}.block_id is b and the number of a block, like b3.`);
    if (quote !== undefined && (typeof quote !== 'string' || !quote.trim() || quote.length > QUOTE_CHARS))
        throw usage(`${what}.quote needs 1-${QUOTE_CHARS} characters, the exact words of one block.`);
    return { kind: 'block', ...(block_id === undefined ? {} : { block_id }), ...(quote === undefined ? {} : { quote }) };
}
function shape(value, what) {
    if (isRecord(value) && value.kind === 'block')
        return blockSpot(value, what);
    let parsed = null;
    try {
        parsed = parseGeometry(value);
    }
    catch { }
    if (!parsed || !isRecord(value))
        throw usage(`${what} is a pin, drawing or region inside the picture, in fractions of it from 0 to 1, or a block of a document.`);
    if (parsed.kind !== 'drawing')
        return parsed;
    const points = value.points;
    if (points.length > ENGINE_LIMITS.points)
        throw usage(`${what} has more than ${ENGINE_LIMITS.points} points.`);
    return { kind: 'drawing', points: points.map(({ x, y }) => ({ x, y })) };
}
export function readEnginePass(input, { from, engine, name }) {
    const pass = Array.isArray(input) ? { findings: input } : input;
    if (!isRecord(pass) || !Array.isArray(pass.findings))
        throw usage('Findings are a JSON list, or an object with a "findings" list.');
    if (pass.schema !== undefined && pass.schema !== ENGINE_SCHEMA)
        throw usage(`This version reads ${ENGINE_SCHEMA} only.`);
    if (engine !== undefined && pass.engine_id !== undefined && pass.engine_id !== engine)
        throw usage('The engine id in the findings is not the one you named.');
    if (pass.expected_version !== undefined && pass.expected_version !== from)
        throw usage('The findings were written for another version of the round.');
    const engine_id = engine ?? pass.engine_id;
    if (typeof engine_id !== 'string' || !ENGINE_ID.test(engine_id))
        throw usage('An engine id is 2-32 lowercase letters, digits or "-", like uxlaw or axe-core.');
    if (pass.findings.length < 1 || pass.findings.length > ENGINE_LIMITS.findings)
        throw usage(`A pass has 1 to ${ENGINE_LIMITS.findings} findings. Send the ones that matter most.`);
    const findings = pass.findings.map((raw, i) => {
        const at = (field) => `findings[${i}].${field}`;
        if (!isRecord(raw))
            throw usage(`findings[${i}] must be an object.`);
        const { rank = i + 1, screen_id, evidence = [] } = raw;
        if (typeof rank !== 'number' || !Number.isSafeInteger(rank))
            throw usage(`${at('rank')} must be a whole number.`);
        if (typeof screen_id !== 'string' || !ROUND_ID.test(screen_id))
            throw usage(`${at('screen_id')} must be a screen id from rounds inspect.`);
        if (!Array.isArray(evidence) || evidence.length > ENGINE_LIMITS.evidence)
            throw usage(`${at('evidence')} is a list of up to ${ENGINE_LIMITS.evidence} lines.`);
        return {
            rank, screen_id, geometry: shape(raw.geometry, at('geometry')), priority: choice(raw.priority, at('priority'), PRIORITIES), label: choice(raw.label, at('label'), EVIDENCE_LABELS),
            title: text(raw.title, at('title'), ENGINE_LIMITS.line), task: text(raw.task, at('task'), ENGINE_LIMITS.line), observation: text(raw.observation, at('observation'), ENGINE_LIMITS.prose),
            impact: text(raw.impact, at('impact'), ENGINE_LIMITS.prose), suggestion: text(raw.suggestion ?? '', at('suggestion'), ENGINE_LIMITS.prose, false),
            refuted_by: text(raw.refuted_by, at('refuted_by'), ENGINE_LIMITS.prose), evidence: evidence.map((line, n) => text(line, `${at('evidence')}[${n}]`, ENGINE_LIMITS.evidenceLine)),
            source: text(raw.source, at('source'), ENGINE_LIMITS.line),
        };
    }).sort((a, b) => a.rank - b.rank);
    if (findings.some(({ rank }, i) => rank !== i + 1))
        throw usage('Ranks run from 1, the most important, without gaps or repeats.');
    const body = {
        schema: ENGINE_SCHEMA, engine_id, engine_name: text(name ?? pass.engine_name ?? engine_id, 'The engine name', ENGINE_LIMITS.name),
        ...(pass.engine_version == null ? {} : { engine_version: text(pass.engine_version, 'engine_version', ENGINE_LIMITS.version) }),
        expected_version: from, ...(pass.summary == null ? {} : { summary: text(pass.summary, 'summary', ENGINE_LIMITS.summary, false) }), findings,
    };
    if (Buffer.byteLength(JSON.stringify(body)) > ENGINE_LIMITS.bytes)
        throw usage(`A pass holds up to ${ENGINE_LIMITS.bytes / 1024} KiB. Shorten the findings.`);
    return body;
}
const words = (description, maxLength = ENGINE_LIMITS.line) => ({ type: 'string', description, minLength: 1, maxLength });
const fraction = { type: 'number', minimum: 0, maximum: 1 };
export const BLOCK_INPUT = {
    block_id: { type: 'string', pattern: BLOCK_ID.source, description: 'For kind "block": the number of the block, like b3. Optional next to quote. Needed only when the same words are in several blocks.' },
    quote: { type: 'string', minLength: 1, maxLength: QUOTE_CHARS, description: 'For kind "block": the exact words you mean, all from one block, as a reader sees them, without marks like ** around them. The server finds the block.' },
};
const point = { type: 'object', properties: { x: fraction, y: fraction }, required: ['x', 'y'], additionalProperties: false };
export const REGION_INPUT = { type: 'object', properties: { kind: { type: 'string', enum: ['region'] }, x: fraction, y: fraction, width: fraction, height: fraction }, required: ['kind', 'x', 'y', 'width', 'height'], additionalProperties: false };
export const PIN_INPUT = { type: 'object', properties: { kind: { type: 'string', enum: ['pin'] }, point }, required: ['kind', 'point'], additionalProperties: false };
export const FINDINGS_INPUT = {
    type: 'array', minItems: 1, maxItems: ENGINE_LIMITS.findings, description: 'Most important first. Leave the rest out.',
    items: {
        type: 'object', additionalProperties: false,
        required: ['screen_id', 'geometry', 'priority', 'label', 'title', 'task', 'observation', 'impact', 'refuted_by', 'source'],
        properties: {
            rank: { type: 'integer', minimum: 1, maximum: ENGINE_LIMITS.findings, description: 'Its place in the list. Left out, the order of the list counts.' },
            screen_id: words('Id of the screen it is about, from tac_get_round_screens.', 64),
            geometry: {
                type: 'object',
                description: 'Where on the screen. On a picture, as fractions of its width and height from the top left: kind "region" (x, y, width, height), "pin" (point { x, y }), or "drawing" (points [{ x, y }, ...]). On a document: kind "block" with quote, block_id, or both.',
                required: ['kind'],
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', enum: ['region', 'pin', 'drawing', 'block'] },
                    x: fraction,
                    y: fraction,
                    width: fraction,
                    height: fraction,
                    point,
                    points: { type: 'array', items: point, minItems: 2, maxItems: ENGINE_LIMITS.points },
                    ...BLOCK_INPUT,
                },
            },
            priority: { type: 'string', enum: PRIORITIES },
            label: { type: 'string', enum: EVIDENCE_LABELS, description: 'How you know. observed-live only for what you saw on these screens; agent-inference for reasoning you have not checked.' },
            title: words('The problem in one line.'),
            task: words('What the visitor is trying to do.'),
            observation: words('What is on the screen.', ENGINE_LIMITS.prose),
            impact: words('What it does to that visitor.', ENGINE_LIMITS.prose),
            suggestion: { type: 'string', description: 'The change you would make.', maxLength: ENGINE_LIMITS.prose },
            refuted_by: words('What someone would observe if this finding were wrong.', ENGINE_LIMITS.prose),
            evidence: { type: 'array', maxItems: ENGINE_LIMITS.evidence, items: words('One measurement or quote.', ENGINE_LIMITS.evidenceLine) },
            source: words('The rule, guideline or check behind it.'),
        },
    },
};
export const bad = (what) => new AgentKitError('bad_response', `tac.so answered with an unexpected ${what}.`);
export function str(value, what, max) {
    if (typeof value !== 'string' || value.length > 6 * max)
        throw bad(what);
    return value;
}
export function match(value, what, pattern) {
    if (typeof value !== 'string' || !pattern.test(value))
        throw bad(what);
    return value;
}
export function whole(value, what) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
        throw bad(what);
    return value;
}
function known(value, what, allowed) {
    const found = allowed.find(each => each === value);
    if (!found)
        throw bad(what);
    return found;
}
export const time = (value) => (typeof value === 'string' && /^[\dTZ:.+-]{1,40}$/.test(value) ? value : null);
export function parseFindingText(value) {
    if (!isRecord(value) || !Array.isArray(value.evidence) || value.evidence.length > ENGINE_LIMITS.evidence)
        throw bad('finding');
    const geometry = parseGeometry(value.geometry), { line, prose } = ENGINE_LIMITS;
    if (!geometry)
        throw bad('finding place');
    return {
        ref: match(value.ref, 'finding name', REF), rank: whole(value.rank, 'finding rank'),
        screen_id: match(value.screen_id, 'finding screen', ROUND_ID), geometry, ...parseBlock(value.block), priority: known(value.priority, 'finding priority', PRIORITIES), label: known(value.label, 'finding label', EVIDENCE_LABELS),
        title: str(value.title, 'finding title', line), task: str(value.task, 'finding task', line), observation: str(value.observation, 'finding text', prose), impact: str(value.impact, 'finding text', prose),
        suggestion: str(value.suggestion, 'finding text', prose), refuted_by: str(value.refuted_by, 'finding text', prose), evidence: value.evidence.map(each => str(each, 'finding evidence', ENGINE_LIMITS.evidenceLine)),
        source: str(value.source, 'finding source', line),
    };
}
export function parseFinding(value) {
    if (!isRecord(value))
        throw bad('finding');
    return {
        id: match(value.id, 'finding id', ROUND_ID), version: whole(value.version, 'finding version'), engine_id: match(value.engine_id, 'engine id', ENGINE_ID), engine_name: str(value.engine_name, 'engine name', ENGINE_LIMITS.name),
        ...parseFindingText(value), disposition: known(value.disposition, 'finding state', DISPOSITIONS), created_at: time(value.created_at),
    };
}
export function parsePass(value) {
    if (!isRecord(value) || !Array.isArray(value.findings) || value.findings.length < 1 || value.findings.length > ENGINE_LIMITS.findings)
        throw bad('engine pass');
    return {
        id: match(value.id, 'pass id', ROUND_ID), version: whole(value.version, 'pass version'), engine_id: match(value.engine_id, 'engine id', ENGINE_ID), engine_name: str(value.engine_name, 'engine name', ENGINE_LIMITS.name),
        engine_version: value.engine_version == null ? null : str(value.engine_version, 'engine version', ENGINE_LIMITS.version), summary: value.summary == null ? null : str(value.summary, 'pass summary', ENGINE_LIMITS.summary),
        created_at: time(value.created_at), findings: value.findings.map(parseFinding),
    };
}
