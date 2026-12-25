import { AgentKitError } from './errors.js';
export const MCP_CLIENTS = ['claude', 'cursor', 'codex', 'omp', 'antigravity'];
export function launchFor(node, script) {
    if (/[\\/]_npx[\\/]/.test(script)) {
        throw new AgentKitError('usage', 'This copy runs from the npx cache, which npm deletes. Run npm install -g @talkandcomment/cli, then talkandcomment setup.');
    }
    return { command: node, args: [script, 'mcp'] };
}
const shellQuote = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
const jsonConfig = (launch) => JSON.stringify({ mcpServers: { talkandcomment: launch } }, null, 2);
export function setupText(client, launch) {
    const line = [launch.command, ...launch.args].map(shellQuote).join(' ');
    switch (client) {
        case 'claude':
            return `# Claude Code: run this once.\nclaude mcp add --scope user talkandcomment -- ${line}`;
        case 'codex':
            return `# Codex: run this once.\ncodex mcp add talkandcomment -- ${line}`;
        case 'antigravity':
            return `# Antigravity: run this once.\nagy mcp add talkandcomment ${line}`;
        case 'cursor':
            return `# Cursor: add to ~/.cursor/mcp.json, or .cursor/mcp.json in one project.\n${jsonConfig(launch)}`;
        case 'omp':
            return `# OMP: add to ~/.omp/agent/mcp.json, or .omp/mcp.json in one project.\n${jsonConfig(launch)}`;
    }
}
