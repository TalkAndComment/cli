import { AgentKitError } from './errors.js';
export const VOICES = ['athena', 'thalia', 'luna', 'orion', 'arcas', 'apollo'];
export const VOICE_CHOICES = [...VOICES, 'off'];
export const VOICE_RULE = `A voice is one of ${VOICES.join(', ')}, or off for no AI voice, written exactly like that.`;
export function assertVoice(value) {
    const voice = VOICE_CHOICES.find(each => each === value);
    if (!voice)
        throw new AgentKitError('usage', VOICE_RULE);
    return voice;
}
export const voiceField = (voice) => (voice === undefined ? {} : { voice: assertVoice(voice) });
