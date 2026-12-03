import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function seal(key, plaintext, context) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function open(key, encoded, context) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 28) throw new Error('Encrypted backup data is incomplete');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}

export function sealLocalConfig(encryptionKey, value) {
  if (!/^[a-f0-9]{64}$/i.test(encryptionKey ?? '')) throw new Error('服务器加密密钥无效');
  return seal(Buffer.from(encryptionKey, 'hex'), Buffer.from(JSON.stringify(value)), 'blog-to-post-local-backup-config-v1');
}

export function openLocalConfig(encryptionKey, encoded) {
  if (!/^[a-f0-9]{64}$/i.test(encryptionKey ?? '')) throw new Error('服务器加密密钥无效');
  return JSON.parse(open(Buffer.from(encryptionKey, 'hex'), encoded, 'blog-to-post-local-backup-config-v1').toString('utf8'));
}
