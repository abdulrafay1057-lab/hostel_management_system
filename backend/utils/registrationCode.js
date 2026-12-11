const crypto = require('crypto');

const generateRegistrationCode = () => crypto.randomBytes(32).toString('base64url');
const hashRegistrationCode = (code) => crypto.createHash('sha256').update(code, 'utf8').digest('hex');

module.exports = { generateRegistrationCode, hashRegistrationCode };
