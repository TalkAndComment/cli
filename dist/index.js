#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runCli } from './cli.js';
import { fileCredentials } from './credentials.js';
import { runCommand } from './watch.js';
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
process.stdout.on('error', () => controller.abort());
function readSecret() {
    const interactive = process.stdin.isTTY === true;
    const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
    const lines = createInterface({ input: process.stdin, output: silent, terminal: interactive });
    if (interactive)
        process.stderr.write('Paste your tac.so / Talk & Comment personal agent key (tac_pk_...), then Enter: ');
    return new Promise(resolve => {
        let answer = '';
        lines.once('line', line => {
            answer = line;
            lines.close();
        });
        lines.once('SIGINT', () => lines.close());
        lines.once('close', () => {
            if (interactive)
                process.stderr.write('\n');
            process.stdin.pause();
            resolve(answer);
        });
    });
}
async function ask(question) {
    const lines = createInterface({ input: process.stdin, output: process.stderr });
    try {
        return await new Promise(resolve => {
            lines.question(question, resolve);
            lines.once('close', () => resolve(''));
        });
    }
    finally {
        lines.close();
    }
}
process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
    fetch: (url, init) => fetch(url, init),
    stdin: process.stdin,
    signal: controller.signal,
    credentials: fileCredentials(process.env),
    readSecret,
    run: runCommand,
    ...(process.stdin.isTTY && process.stderr.isTTY ? { ask } : {}),
    node: { version: process.versions.node, path: process.execPath, script: fileURLToPath(import.meta.url) },
});
