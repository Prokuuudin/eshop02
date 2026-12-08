const { isIP } = require('node:net')

// The client address may only come from a header that the hosting layer sets itself.
// cf-connecting-ip / x-forwarded-for / x-real-ip can be written by the client and must not
// identify it on any host.
//
// iisnode (Windows/IIS, the default): nothing sits in front of IIS, so the one trusted source
// is the IIS REMOTE_ADDR server variable, which iisnode forwards as x-iisnode-remote_addr when
// web.config has <iisnode promoteServerVars="REMOTE_ADDR" />.
//
// passenger (Linux/Plesk): Phusion Passenger (>= 5.0.21) sets the secure header
// "!~Passenger-Client-Address" and rejects any client request that carries a "!~" header,
// so it cannot be spoofed. It must not be trusted under IIS, where a client can send it.
const CLIENT_SUPPLIED_IP_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip']
const TRUSTED_IP_HEADERS = {
    iisnode: 'x-iisnode-remote_addr',
    passenger: '!~passenger-client-address',
}
const DEFAULT_CLIENT_IP_SOURCE = 'iisnode'

/**
 * Validates the CLIENT_IP_SOURCE env value once at startup. Empty means the iisnode default;
 * an unknown value throws so a typo cannot silently drop every client address.
 */
function resolveClientIpSource(value) {
    const source = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_CLIENT_IP_SOURCE
    if (!Object.hasOwn(TRUSTED_IP_HEADERS, source)) {
        throw new Error(`Invalid CLIENT_IP_SOURCE value: ${source} (expected ${Object.keys(TRUSTED_IP_HEADERS).join(' or ')})`)
    }
    return source
}

/**
 * Replaces client-controlled IP headers with a single x-forwarded-for derived from the
 * trusted header of the given source. A missing, repeated (comma-joined) or malformed value
 * sets nothing, so the app's readers fall back to 'unknown' instead of trusting the client.
 * Mutates and returns the Node request headers object.
 */
function applyTrustedClientIp(headers, source = DEFAULT_CLIENT_IP_SOURCE) {
    const trusted = Object.hasOwn(TRUSTED_IP_HEADERS, source) ? headers[TRUSTED_IP_HEADERS[source]] : undefined
    for (const name of CLIENT_SUPPLIED_IP_HEADERS) delete headers[name]

    const value = typeof trusted === 'string' ? trusted.trim() : ''
    if (value && !value.includes(',') && isIP(value) !== 0) {
        headers['x-forwarded-for'] = value
    }
    return headers
}

module.exports = { applyTrustedClientIp, resolveClientIpSource }
