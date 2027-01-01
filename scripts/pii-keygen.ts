import crypto from 'node:crypto';

const encryptionKey = crypto.randomBytes(32).toString('base64');
const hmacKey = crypto.randomBytes(32).toString('base64');

console.log(`PII_ENCRYPTION_KEY=${encryptionKey}`);
console.log(`PII_HMAC_KEY=${hmacKey}`);
