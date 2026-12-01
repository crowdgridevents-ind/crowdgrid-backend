const zlib = require('zlib');

/**
 * Compresses JSON API responses (Node's built-in zlib, no extra package).
 *
 * The events list is about 36 KB of JSON; compressed it is a few KB, which matters on
 * mobile data at a crowded mela. Only res.json bodies of 1 KB or more are compressed;
 * Brotli is used when the browser accepts it, otherwise gzip. Uploads, photos, PDFs
 * and Socket.IO are untouched.
 */
const MIN_BYTES = 1024;

const compressJson = (req, res, next) => {
    const accepts = String(req.headers['accept-encoding'] || '');
    const br = /\bbr\b/.test(accepts);
    const gzip = /\bgzip\b/.test(accepts);
    if (!br && !gzip) return next();

    const json = res.json.bind(res);
    res.json = (body) => {
        const text = JSON.stringify(body);
        if (text === undefined || Buffer.byteLength(text) < MIN_BYTES || res.getHeader('Content-Encoding')) return json(body);
        const raw = Buffer.from(text);
        const packed = br
            ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
            : zlib.gzipSync(raw, { level: 6 });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', br ? 'br' : 'gzip');
        res.append('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', packed.length);
        return res.end(packed);
    };
    next();
};

module.exports = { compressJson };
