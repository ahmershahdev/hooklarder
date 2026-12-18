import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Binary } from 'mongodb';
import type { StoredEvent } from './events.js';

export interface EncryptionMetadata {
  iv: Binary;
  tag: Binary;
}

export function encryptionKey(value: string | undefined): Buffer {
  const key = Buffer.from(value ?? '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('HOOKLARDER_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  }
  return key;
}

function additionalData(event: StoredEvent): Buffer {
  return Buffer.from(JSON.stringify([event._id, event.source]));
}

export interface EncryptedBytes { body: Binary; encryption: EncryptionMetadata }

export function encryptBytes(value: Uint8Array, key: Buffer, aad: Buffer): EncryptedBytes {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return { body: new Binary(ciphertext),
    encryption: { iv: new Binary(iv), tag: new Binary(cipher.getAuthTag()) } };
}

export function decryptBytes(value: EncryptedBytes, key: Buffer | undefined, aad: Buffer): Buffer {
  if (!key) throw new Error('Encryption key is required for this record');
  const decipher = createDecipheriv('aes-256-gcm', key, value.encryption.iv.value(), { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(value.encryption.tag.value());
  return Buffer.concat([decipher.update(value.body.value()), decipher.final()]);
}

export function encryptEvent(event: StoredEvent, key: Buffer): StoredEvent {
  return { ...event, ...encryptBytes(event.body.value(), key, additionalData(event)) };
}

export function readEventBody(event: StoredEvent, key?: Buffer): Buffer {
  if (event.expiredAt) throw new Error('Payload retention expired');
  if (!event.encryption) return Buffer.from(event.body.value());
  return decryptBytes({ body: event.body, encryption: event.encryption }, key, additionalData(event));
}
