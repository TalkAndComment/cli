import { AgentKitError } from '../errors.js';
import { assertCollection, checkPublicTarget, parseNoteRef } from '../url-policy.js';
export const GUIDE = {
    uri: 'tacso://guide/which-tool',
    name: 'which-tool',
    title: 'Which tacso tool to use',
    description: 'Which tool fits which request, and which ones need no key.',
    mimeType: 'text/markdown',
};
export const GUIDE_TEXT = `# Which tacso tool to use

## No key needed

| You want to | Tool |
| --- | --- |
| Know what a voice note says, from its talkandcomment.com/p/ or tac.im/p/ link | \`tac_read_note\` |
| Have a live public page checked by a program, in a minute | \`tac_check_page\` |
| Find out why something does not work | \`tac_doctor\` |

## A person looks at it (Pro key)

| You want to | Tool |
| --- | --- |
| Get comments on a public page | \`tac_capture_page\` |
| Get comments on one local or signed-in screen | \`tac_screenshot\` |
| Get a plan, a document or a set of pictures approved | \`tac_publish_review\` |
| Show what you built, step by step, and hear what its owner says | \`tac_publish_walkthrough\` |
| Ask reviewers one question | \`tac_ask_human\` |
| Wait for the answer | \`tac_wait_review\` |

## Work through feedback (Pro key)

| You want to | Tool |
| --- | --- |
| Find a round or a project | \`tac_list_rounds\`, \`tac_list_collections\` |
| Read every note on one round, or on a project | \`tac_pull_round\`, \`tac_pull_collection\` |
| See the pictures the notes are on | \`tac_get_round_screens\` |
| Notice new notes on a project | \`tac_watch_collection\` |
| Show the fixed page on the same link | \`tac_recapture_page\` |
| Tell reviewers what you changed | \`tac_post_response\` |
| Post what your own checker found | \`tac_post_engine_findings\` |

## When to use something else

- A page on localhost or behind a sign-in can't be opened by tac.so. Take a screenshot yourself and use \`tac_screenshot\`.
- \`tac_check_page\` measures pixels on the first screen. It does not replace an accessibility audit, a functional test or a person's opinion.
- For comments on source code, use your code review tool.

Only a person can approve a round. \`tac_pull_round\`, \`tac_pull_collection\`, \`tac_get_round_screens\` and \`tac_wait_review\` record a 'Pulled by' mark that the round's owner sees. \`tac_watch_collection\` does so only when it fetches a round that changed, and not while nothing is new.
`;
export const PROMPTS = [
    {
        name: 'review-my-ui',
        title: 'Get feedback on the UI I just changed',
        description: 'Show finished UI work on your own screenshots, and wait for the answer. Needs a Pro key.',
        arguments: [],
        text: () => 'Show me the UI work you just finished, so that I can answer on the exact spot. Take screenshots of what changed and look at them for private data first. ' +
            'Publish them with tac_publish_walkthrough, 3 to 6 stops, most important first, or with tac_screenshot if one picture is enough. Give me the link, then call tac_wait_review and act on my answers.',
    },
    {
        name: 'check-live-page',
        title: 'Check a live page',
        description: 'Free UX check of a public page: up to 5 measured findings on desktop and phone screenshots. No key.',
        arguments: [{ name: 'url', description: 'Address of the public page, like https://example.com.', required: true }],
        text: ({ url = '' }, allowLocal) => `Check ${checkPublicTarget(url, allowLocal)} with tac_check_page. Tell me what it found, most important first, with the number behind each finding. ` +
            'If you have the source of the page, find what each finding is about there, and leave out the ones whose "refuted_by" turns out to be true. Ask me before you change anything.',
    },
    {
        name: 'read-voice-note',
        title: 'Read a voice note',
        description: 'What a public Talk & Comment voice note says, from its link. No key.',
        arguments: [{ name: 'url', description: 'Link of the note, like https://talkandcomment.com/p/<id>.', required: true }],
        text: ({ url = '' }) => {
            const { uid, origin } = parseNoteRef(url, 'https://talkandcomment.com');
            return `Read the voice note ${origin}/p/${uid} with tac_read_note and tell me what the person says. If they ask for a change, tell me what they ask for and wait for my answer before you do it.`;
        },
    },
    {
        name: 'pull-open-feedback',
        title: 'Work through open feedback',
        description: 'Read every open note on your rounds or on one project, and plan the fixes. Needs a Pro key.',
        arguments: [{ name: 'collection', description: 'The project, like client-site. Left out, you pick from the list of rounds.', required: false }],
        text: ({ collection }) => `${collection === undefined ? 'List my open review rounds with tac_list_rounds, ask me which one to work on, and read its notes with tac_pull_round.' : `Read the open feedback of the collection ${assertCollection(collection)} with tac_pull_collection.`} ` +
            'For each note, say what it points at, which file renders that, and the smallest change that answers it. Show me this plan before you edit.',
    },
];
export function promptText(prompt, given, allowLocal) {
    const args = {};
    for (const [name, value] of Object.entries(given)) {
        if (!prompt.arguments.some(each => each.name === name))
            throw new AgentKitError('usage', `Unknown argument ${name.slice(0, 40)}.`);
        if (typeof value !== 'string')
            throw new AgentKitError('usage', `${name} must be a string.`);
        if (value.trim())
            args[name] = value.trim();
    }
    for (const { name, required } of prompt.arguments)
        if (required && args[name] === undefined)
            throw new AgentKitError('usage', `${name} is required.`);
    return prompt.text(args, allowLocal);
}
