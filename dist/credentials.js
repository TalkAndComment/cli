import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentKitError } from './errors.js';
import { isRecord } from './http.js';
const MAX_BYTES = 4096;
const code = (error) => (error instanceof Error && 'code' in error ? error.code : undefined);
export function fileCredentials(env, platform = process.platform) {
    const base = platform === 'win32' ? env.APPDATA : env.XDG_CONFIG_HOME;
    const root = base && path.isAbsolute(base) ? base : path.join(os.homedir(), '.config');
    const file = path.join(root, 'talkandcomment', 'credentials.json');
    const unusable = (why) => new AgentKitError('invalid_api_key', `${file} ${why}. Run talkandcomment logout, then login again.`);
    return {
        file,
        async load() {
            let stats;
            try {
                stats = await lstat(file);
            }
            catch (error) {
                if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR')
                    return null;
                throw unusable('cannot be read');
            }
            if (!stats.isFile() || stats.size > MAX_BYTES)
                throw unusable('is not a credentials file');
            if (platform !== 'win32' && (stats.mode & 0o077) !== 0)
                throw unusable('can be read by other users');
            let value;
            try {
                value = JSON.parse(await readFile(file, 'utf8'));
            }
            catch {
                throw unusable('cannot be read');
            }
            if (!isRecord(value) || typeof value.api_key !== 'string' || typeof value.base_url !== 'string')
                throw unusable('is not a credentials file');
            return { api_key: value.api_key, base_url: value.base_url };
        },
        async save(value) {
            const directory = path.dirname(file);
            const temporary = path.join(directory, `.${randomBytes(6).toString('hex')}.tmp`);
            try {
                await mkdir(directory, { recursive: true, mode: 0o700 });
                const handle = await open(temporary, 'wx', 0o600);
                try {
                    await handle.writeFile(`${JSON.stringify(value)}\n`);
                    await handle.sync();
                }
                finally {
                    await handle.close();
                }
                await chmod(temporary, 0o600);
                await rename(temporary, file);
            }
            catch {
                await rm(temporary, { force: true });
                throw new AgentKitError('storage', `Could not write ${file}. Set TAC_API_KEY instead.`);
            }
        },
        async remove() {
            try {
                await rm(file);
                return true;
            }
            catch (error) {
                if (code(error) === 'ENOENT')
                    return false;
                throw new AgentKitError('storage', `Could not delete ${file}.`);
            }
        },
    };
}
export async function resolveKey(env, store, baseUrl) {
    if (env.TAC_API_KEY)
        return { apiKey: env.TAC_API_KEY, source: 'TAC_API_KEY' };
    const stored = await store?.load();
    if (!stored)
        return { apiKey: undefined, source: 'none' };
    if (stored.base_url !== baseUrl) {
        throw new AgentKitError('unsafe_url', `The saved key was accepted by a different TAC server, so it is not sent to ${baseUrl}. Log in again to switch.`);
    }
    return { apiKey: stored.api_key, source: 'login' };
}
