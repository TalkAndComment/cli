const PERSONAL_KEY = /tac_pk_[A-Za-z0-9_-]+/g;
const JWT = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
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
