import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
import { runningAgent } from './queue.js';
import { plainText, safeJson } from './untrusted.js';
import { assertCollection } from './url-policy.js';
import { readPrivateStateText } from './watch.js';
const execFileAsync = promisify(execFile);
export const HOOK_MODES = ['prompt', 'auto-watch'];
export const HOOK_CLIENTS = ['claude', 'cursor', 'codex', 'omp', 'antigravity'];
export const HOOK_LIMITS = {
    defaultCooldownSec: 300,
    maxCooldownSec: 86_400,
    maxStdinBytes: 256 * 1024,
    maxStateBytes: 128 * 1024,
    maxDirtyFiles: 200,
};
const EXCLUDED_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    '.next',
    '.nuxt',
    '.svelte-kit',
    '.astro',
    '.output',
    '.cache',
    '.turbo',
    'coverage',
    '__tests__',
    '__mocks__',
    '__fixtures__',
    '__snapshots__',
    'test',
    'tests',
    'spec',
    'specs',
    'e2e',
    'cypress',
    'playwright',
    '.git',
    'pods',
    'deriveddata',
    '.build',
]);
const WEB_UI_EXT = /\.(?:css|scss|sass|less|tsx|jsx|vue|svelte|astro|html|mdx)$/i;
const COMPONENT_CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro|css|scss|sass|less|html|mdx|svg)$/i;
const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec|stories|story|e2e)\.[^/]+$|\.d\.ts$|(?:\b|\/)[^/]+(?:Tests?|UITests?|Spec)\.swift$/i;
const APPLE_UI_DIR = /(?:^|\/)(?:Views|Screens|Components)\/.*\.swift$/;
export function hooksDisabled(env) {
    const ci = env.CI?.trim().toLowerCase();
    if (ci && ci !== '0' && ci !== 'false')
        return true;
    const noHooks = env.TAC_NO_HOOKS?.trim().toLowerCase();
    return noHooks === '1' || noHooks === 'true';
}
function normalizePath(filePath) {
    const trimmed = filePath.trim();
    if (!trimmed || trimmed.includes('\0'))
        return '';
    return trimmed.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}
export function isUiFile(filePath) {
    const normalized = normalizePath(filePath);
    if (!normalized)
        return false;
    const segments = normalized.split('/').filter(Boolean);
    if (!segments.length)
        return false;
    for (let i = 0; i < segments.length - 1; i++) {
        if (EXCLUDED_DIRS.has(segments[i].toLowerCase()))
            return false;
    }
    const base = segments.at(-1);
    const lower = normalized.toLowerCase();
    if (TEST_FILE.test(normalized))
        return false;
    if (WEB_UI_EXT.test(base))
        return true;
    if (/^tailwind\.config\.[^/]+$/i.test(base))
        return true;
    if (segments.some(s => s.toLowerCase() === 'app') && /^page\.[^/]+$/i.test(base))
        return true;
    if (segments.slice(0, -1).some(s => s.toLowerCase() === 'components') && COMPONENT_CODE_EXT.test(base))
        return true;
    if (APPLE_UI_DIR.test(normalized))
        return true;
    if (segments.slice(0, -1).some(s => s.toLowerCase().endsWith('.xcassets')))
        return true;
    if (lower.endsWith('.storyboard') || lower.endsWith('.xib'))
        return true;
    return false;
}
export function hookStateDir(env, platform = process.platform) {
    const base = platform === 'win32' ? (env.LOCALAPPDATA ?? env.APPDATA) : env.XDG_STATE_HOME;
    const root = base && path.isAbsolute(base) ? base : path.join(os.homedir(), '.local', 'state');
    return path.join(root, 'talkandcomment', 'hooks');
}
export function repoHash(cwd) {
    return createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
}
export function hookStatePath(cwd, env, platform = process.platform) {
    return path.join(hookStateDir(env, platform), `${repoHash(cwd)}.json`);
}
export function hookWatchStatePath(cwd, collection, env, platform = process.platform) {
    return path.join(hookStateDir(env, platform), `watch-${repoHash(cwd)}-${assertCollection(collection)}.json`);
}
const emptyState = () => ({ version: 1, dirty: [], lastPromptedAt: 0 });
export async function readHookState(file, platform = process.platform) {
    const text = await readPrivateStateText(file, { label: 'Hook state file', maxBytes: HOOK_LIMITS.maxStateBytes, platform });
    if (text === undefined)
        return emptyState();
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return emptyState();
    }
    if (!isRecord(raw))
        return emptyState();
    const dirty = Array.isArray(raw.dirty)
        ? raw.dirty.filter((item) => typeof item === 'string' && item.length > 0 && item.length <= 1024).slice(0, HOOK_LIMITS.maxDirtyFiles)
        : [];
    const lastPromptedAt = typeof raw.lastPromptedAt === 'number' && Number.isFinite(raw.lastPromptedAt) && raw.lastPromptedAt >= 0 ? raw.lastPromptedAt : 0;
    return { version: 1, dirty, lastPromptedAt };
}
export async function writeHookState(file, state) {
    const resolved = path.resolve(file);
    const directory = path.dirname(resolved);
    const temporary = path.join(directory, `.${randomBytes(6).toString('hex')}.tmp`);
    try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const handle = await open(temporary, 'wx', 0o600);
        try {
            await handle.writeFile(`${JSON.stringify({ version: 1, dirty: state.dirty.slice(0, HOOK_LIMITS.maxDirtyFiles), lastPromptedAt: state.lastPromptedAt }, null, 2)}\n`);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        await chmod(temporary, 0o600);
        await rename(temporary, resolved);
    }
    catch {
        await rm(temporary, { force: true });
        throw new AgentKitError('storage', `Could not write hook state file ${file}.`);
    }
}
export async function readBoundedStdin(stdin, maxBytes = HOOK_LIMITS.maxStdinBytes) {
    if (!stdin || ('isTTY' in stdin && stdin.isTTY === true))
        return '';
    const chunks = [];
    let total = 0;
    for await (const raw of stdin) {
        const chunk = typeof raw === 'string' ? Buffer.from(raw) : raw;
        const room = maxBytes - total;
        if (room <= 0)
            break;
        chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        total += Math.min(chunk.length, room);
        if (total >= maxBytes)
            break;
    }
    return Buffer.concat(chunks, total).toString('utf8');
}
const MAX_COLLECT_DEPTH = 16;
function collectStrings(value, out, depth = 0) {
    if (depth > MAX_COLLECT_DEPTH || !isRecord(value))
        return;
    for (const key of ['file_path', 'filePath', 'path', 'target_file', 'notebook_path']) {
        const candidate = value[key];
        if (typeof candidate === 'string' && candidate.trim())
            out.push(candidate);
    }
    if (isRecord(value.tool_input))
        collectStrings(value.tool_input, out, depth + 1);
    if (isRecord(value.input))
        collectStrings(value.input, out, depth + 1);
    if (Array.isArray(value.files)) {
        for (const item of value.files) {
            if (typeof item === 'string' && item.trim())
                out.push(item);
            else
                collectStrings(item, out, depth + 1);
        }
    }
    if (Array.isArray(value.edits)) {
        for (const item of value.edits)
            collectStrings(item, out, depth + 1);
    }
}
export function extractHookPaths(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return [];
    const out = [];
    try {
        collectStrings(JSON.parse(trimmed), out);
        return out;
    }
    catch {
        const prefix = trimmed.slice(0, 64 * 1024);
        const pattern = /"(?:file_path|filePath|path|target_file|notebook_path)"\s*:\s*("(?:[^"\\]|\\.)*")/g;
        for (const match of prefix.matchAll(pattern)) {
            if (!match[1])
                continue;
            try {
                const value = JSON.parse(match[1]);
                if (typeof value === 'string' && value.trim())
                    out.push(value);
            }
            catch {
            }
        }
        return out;
    }
}
function repoRelative(cwd, filePath) {
    const trimmed = filePath.trim();
    if (path.isAbsolute(trimmed)) {
        const rel = path.relative(path.resolve(cwd), path.resolve(trimmed));
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
            return rel.replaceAll('\\', '/');
    }
    return normalizePath(trimmed);
}
export async function gitDirtyFiles(cwd) {
    try {
        const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '-uall', '-z'], {
            cwd,
            timeout: 2_000,
            maxBuffer: 512 * 1024,
        });
        const entries = stdout.split('\0');
        const files = [];
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry || entry.length < 4)
                continue;
            const status = entry.slice(0, 2);
            const file = entry.slice(3);
            if (file)
                files.push(file);
            if (status.includes('R') || status.includes('C'))
                i++;
        }
        return files;
    }
    catch {
        return [];
    }
}
export function parseHookMode(value) {
    if (value === undefined)
        return 'prompt';
    const found = HOOK_MODES.find(mode => mode === value);
    if (!found)
        throw new AgentKitError('usage', `--mode must be one of ${HOOK_MODES.join(', ')}.`);
    return found;
}
export function detectHookClient(env, explicit) {
    if (explicit !== undefined) {
        const normalized = explicit.trim().toLowerCase();
        if (normalized === 'plain' || normalized === 'shell')
            return 'plain';
        if (normalized === 'claude-code')
            return 'claude';
        const found = HOOK_CLIENTS.find(name => name === normalized);
        if (!found)
            throw new AgentKitError('usage', `--client must be one of ${HOOK_CLIENTS.join(', ')}, plain.`);
        return found;
    }
    const detected = runningAgent(env);
    if (detected === 'claude-code')
        return 'claude';
    if (detected === 'cursor' || detected === 'codex' || detected === 'omp' || detected === 'antigravity')
        return detected;
    return 'plain';
}
export async function parseCodexNotifyPayload(raw) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) {
        throw new AgentKitError('usage', 'hook stop only accepts a Codex notify JSON payload object as a positional argument.');
    }
    const bounded = trimmed.length > HOOK_LIMITS.maxStdinBytes ? trimmed.slice(0, HOOK_LIMITS.maxStdinBytes) : trimmed;
    let candidate;
    try {
        const parsed = JSON.parse(bounded);
        if (!isRecord(parsed)) {
            throw new AgentKitError('usage', 'hook stop Codex notify payload must be a JSON object.');
        }
        candidate = parsed.cwd;
    }
    catch (error) {
        if (error instanceof AgentKitError)
            throw error;
        if (trimmed.length <= HOOK_LIMITS.maxStdinBytes) {
            throw new AgentKitError('usage', 'hook stop Codex notify payload is not valid JSON.');
        }
        const match = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(bounded.slice(0, 64 * 1024));
        if (match?.[1]) {
            try {
                candidate = JSON.parse(match[1]);
            }
            catch {
                candidate = undefined;
            }
        }
    }
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 4096 || candidate.includes('\0')) {
        return {};
    }
    const rawCwd = candidate.trim();
    if (!path.isAbsolute(rawCwd))
        return {};
    const resolved = path.resolve(rawCwd);
    try {
        const stats = await stat(resolved);
        return stats.isDirectory() ? { cwd: resolved } : {};
    }
    catch {
        return {};
    }
}
export async function markUiFiles(options) {
    const candidates = options.files?.length ? options.files : extractHookPaths(await readBoundedStdin(options.stdin));
    const matched = [...new Set(candidates.map(f => repoRelative(options.cwd, f)).filter(isUiFile))];
    if (!matched.length)
        return { recorded: [] };
    const file = options.stateFile ?? hookStatePath(options.cwd, options.env, options.platform);
    const state = await readHookState(file, options.platform);
    const merged = [...new Set([...state.dirty, ...matched])].slice(0, HOOK_LIMITS.maxDirtyFiles);
    await writeHookState(file, { ...state, dirty: merged });
    return { recorded: matched };
}
export async function evaluateStopPrompt(options) {
    const file = options.stateFile ?? hookStatePath(options.cwd, options.env, options.platform);
    const state = await readHookState(file, options.platform);
    const gitFiles = options.diffGit ? (await (options.getGitFiles ?? gitDirtyFiles)(options.cwd)).map(f => repoRelative(options.cwd, f)) : [];
    const dirty = [...new Set([...state.dirty, ...gitFiles].filter(isUiFile))].slice(0, HOOK_LIMITS.maxDirtyFiles);
    if (!dirty.length)
        return { triggered: false, files: [] };
    const now = (options.now ?? Date.now)();
    if (state.lastPromptedAt > 0 && now - state.lastPromptedAt < options.cooldownMs) {
        return { triggered: false, files: dirty };
    }
    await writeHookState(file, { version: 1, dirty: [], lastPromptedAt: now });
    const sample = plainText(dirty.slice(0, 2).join(', ')).replace(/[\r\n\t]+/g, ' ').trim();
    const count = dirty.length;
    const message = `UI changed (${count} file${count === 1 ? '' : 's'}, e.g. ${sample}). Want a tac.so walkthrough (tac_publish_walkthrough) or screenshot (${options.bin} screenshot <file>) before closing?`;
    const output = options.json
        ? safeJson({ action: 'prompt', files: dirty, message })
        : options.client === 'claude' || options.client === 'cursor'
            ? safeJson({ systemMessage: message, additionalContext: message })
            : message;
    return { triggered: true, files: dirty, message, output };
}
