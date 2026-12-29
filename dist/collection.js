import { asAgentKitError } from './errors.js';
export const COLLECTION_PULL = { rounds: 20, bytes: 1024 * 1024 };
const FACTS_BYTES = 40 * 1024;
const MAX_PAGES = 200;
const LISTED_ROUNDS = 100;
export async function pullCollection(edge, collection, { latest = false, signal }, output) {
    const listed = await edge.rounds(collection, signal);
    const open = listed.filter(round => round.status !== 'closed');
    const pull = {
        collection, latest, open_rounds: open.length,
        ...(listed.length >= LISTED_ROUNDS && open.length === listed.length ? { open_rounds_may_be_more: true } : {}),
        rounds: [], omitted: [], skipped: [],
    };
    const wanted = latest ? 1 : COLLECTION_PULL.rounds;
    let room = COLLECTION_PULL.bytes - FACTS_BYTES, full = false;
    for (const { id, url } of open.slice(0, wanted)) {
        const ref = { round_id: id, url };
        if (full) {
            pull.omitted.push({ ...ref, reason: 'size_limit', next: output.next(id) });
            continue;
        }
        let kept = 0, over = false;
        const fits = (page) => {
            const bytes = output.bytes(page);
            over = bytes > room;
            if (!over)
                kept = bytes;
            return !over;
        };
        let page;
        try {
            page = await edge.pull(id, 0, signal, { maxPages: MAX_PAGES, fits });
        }
        catch (error) {
            const { code } = asAgentKitError(error);
            if (code !== 'not_found' && code !== 'round_closed')
                throw error;
            pull.skipped.push({ ...ref, reason: code === 'not_found' ? 'gone' : 'closed' });
            continue;
        }
        if (page.writes_closed || page.round.state === 'approved') {
            pull.skipped.push({ ...ref, reason: 'closed' });
            continue;
        }
        full = over;
        if (!kept) {
            pull.omitted.push({ ...ref, reason: 'size_limit', next: output.next(id) });
            continue;
        }
        room -= kept;
        pull.rounds.push(page);
        if (page.has_more)
            pull.omitted.push({ ...ref, reason: 'more_notes', next: output.next(id, page.cursor) });
    }
    if (!latest)
        for (const { id, url } of open.slice(wanted))
            pull.omitted.push({ round_id: id, url, reason: 'round_limit', next: output.next(id) });
    return pull;
}
