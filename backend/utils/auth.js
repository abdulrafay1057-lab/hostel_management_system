const crypto = require('crypto');
const { promisify } = require('node:util');
const { config } = require('../config/env');
const scrypt = promisify(crypto.scrypt);
const SECRET = config.jwtSecret;

const hashPassword = async (password) => {
    if (typeof password !== 'string') throw new TypeError('Password must be a string.');
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = await scrypt(password, salt, 64);
    return `${salt}:${derived.toString('hex')}`;
};

const verifyPassword = async (password, stored) => {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split(':');
    if (parts.length !== 2) return false;
    const [salt, key] = parts;
    if (!/^[a-f\d]{32}$/i.test(salt) || !/^[a-f\d]{128}$/i.test(key)) return false;
    try {
        const derived = await scrypt(password, salt, 64);
        const keyBuf = Buffer.from(key, 'hex');
        return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
    } catch {
        return false;
    }
};

const b64url = (input) => Buffer.from(input).toString('base64url');

const signToken = (payload, expiresInSeconds = 7 * 24 * 60 * 60, now = Date.now()) => {
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify({
        ...payload,
        exp: Math.floor(now / 1000) + expiresInSeconds
    }));
    const sig = crypto
        .createHmac('sha256', SECRET)
        .update(`${header}.${body}`)
        .digest('base64url');
    return `${header}.${body}.${sig}`;
};

const verifyToken = (token) => {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;

    try {
        const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
        if (decodedHeader.alg !== 'HS256' || decodedHeader.typ !== 'JWT') return null;
    } catch {
        return null;
    }

    const expected = crypto
        .createHmac('sha256', SECRET)
        .update(`${header}.${body}`)
        .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return null;
    }
    try {
        const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!Number.isFinite(decoded.exp) || decoded.exp <= Math.floor(Date.now() / 1000)) {
            return null;
        }
        return decoded;
    } catch {
        return null;
    }
};

module.exports = { hashPassword, verifyPassword, signToken, verifyToken };
