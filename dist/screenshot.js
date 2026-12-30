import { AgentKitError } from './errors.js';
import { audioType, imageType, readLocal, WALKTHROUGH_LIMITS } from './walkthrough.js';
export async function planScreenshot({ path: picturePath, title, url, collection, note, voice: voicePath }, names = { picture: 'The screenshot file', voice: '--voice' }) {
    const bytes = await readLocal(picturePath, names.picture, WALKTHROUGH_LIMITS.pictureBytes);
    const mime = imageType(bytes);
    if (!mime)
        throw new AgentKitError('usage', `${names.picture} is not a PNG or JPEG picture.`);
    let voice;
    if (voicePath !== undefined) {
        const voiceBytes = await readLocal(voicePath, names.voice, WALKTHROUGH_LIMITS.recordingBytes);
        const voiceMime = audioType(voiceBytes);
        if (!voiceMime)
            throw new AgentKitError('usage', `${names.voice} is not an MP4 or WebM recording.`);
        voice = { bytes: voiceBytes, mime: voiceMime };
    }
    return {
        picture: { bytes, mime },
        ...(title === undefined ? {} : { title }),
        ...(url === undefined ? {} : { url }),
        ...(collection === undefined ? {} : { collection }),
        ...(note === undefined ? {} : { note }),
        ...(voice === undefined ? {} : { voice }),
    };
}
