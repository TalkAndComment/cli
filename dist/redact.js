const PERSONAL_KEY = /tac_pk_[A-Za-z0-9_-]+/g;
function isBase64UrlChar(code) {
    return ((code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 95 ||
        code === 45);
}
const JWT = {
    [Symbol.replace](input, replacement) {
        if (!input.includes('eyJ') || !input.includes('.'))
            return input;
        const len = input.length;
        let out = '';
        let emitPos = 0;
        let scanPos = 0;
        while (scanPos < len) {
            const idx = input.indexOf('eyJ', scanPos);
            if (idx === -1)
                break;
            let i = idx + 3;
            while (i < len && isBase64UrlChar(input.charCodeAt(i)))
                i++;
            if (i >= len || input.charCodeAt(i) !== 46) {
                scanPos = i + 1;
                continue;
            }
            const dot1 = i;
            let j = dot1 + 1;
            while (j < len && isBase64UrlChar(input.charCodeAt(j)))
                j++;
            if (j === dot1 + 1) {
                scanPos = dot1 + 1;
                continue;
            }
            if (j >= len || input.charCodeAt(j) !== 46) {
                scanPos = j + 1;
                continue;
            }
            let k = j + 1;
            while (k < len && isBase64UrlChar(input.charCodeAt(k)))
                k++;
            out += input.slice(emitPos, idx) + replacement;
            emitPos = k;
            scanPos = k;
        }
        return emitPos === 0 ? input : out + input.slice(emitPos);
    },
};
const BEARER = /\b(Bearer)\s+[^\s"',;\\]+/gi;
export function redact(text, secrets = []) {
    let out = text;
    for (const secret of secrets) {
        for (const form of [secret, secret?.replace(/^tac_pk_/, '')]) {
            if (form && form.length >= 8)
                out = out.split(form).join('[redacted]');
        }
    }
    return out.replace(PERSONAL_KEY, 'tac_pk_[redacted]').replace(JWT, '[redacted-jwt]').replace(BEARER, '$1 [redacted]');
}
