import { startAuthentication, bufferToBase64URLString, base64URLStringToBuffer } from '@simplewebauthn/browser';
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';

export type EonCredentials = { email: string; password: string };
export type SavedEonLogin = { credentialId: string; iv: string; ciphertext: string };

const storageKey = 'heat-water-meter:eon-login:v1';
const purpose = new TextEncoder().encode(storageKey);

export function readEonLogin(): SavedEonLogin | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (value && [value.credentialId, value.iv, value.ciphertext].every(
      field => typeof field === 'string' && /^[A-Za-z0-9_-]+$/.test(field),
    )) return value;
  } catch { /* storage may be unavailable */ }
}

export function storeEonLogin(login?: SavedEonLogin) {
  if (login) localStorage.setItem(storageKey, JSON.stringify(login));
  else localStorage.removeItem(storageKey);
}

export async function eonPasskey(
  options: PublicKeyCredentialRequestOptionsJSON,
  verify: (response: AuthenticationResponseJSON) => Promise<unknown>,
  credentialId?: string,
) {
  const assertion = await startAuthentication({
    optionsJSON: {
      ...options,
      ...(credentialId ? { allowCredentials: [{ id: credentialId, type: 'public-key' }] } : {}),
      extensions: { prf: { eval: { first: purpose } } } as PublicKeyCredentialRequestOptionsJSON['extensions'],
    },
  });
  const extensions = assertion.clientExtensionResults as { prf?: { results?: { first?: ArrayBuffer } } };
  const secret = extensions.prf?.results?.first;
  if (!secret || secret.byteLength !== 32) {
    throw new Error('Try a passkey and browser that support passkey encryption, or sign in with your E.ON password without saving.');
  }
  try {
    await verify({ ...assertion, clientExtensionResults: {} });
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { key, credentialId: assertion.id };
  } finally {
    new Uint8Array(secret).fill(0);
  }
}

export async function encryptEonLogin(credentials: EonCredentials, key: CryptoKey, credentialId: string): Promise<SavedEonLogin> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(credentials));
  try {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: purpose }, key, plaintext);
    return { credentialId, iv: bufferToBase64URLString(iv.buffer), ciphertext: bufferToBase64URLString(ciphertext) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptEonLogin(login: SavedEonLogin, key: CryptoKey): Promise<EonCredentials> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64URLStringToBuffer(login.iv), additionalData: purpose },
    key,
    base64URLStringToBuffer(login.ciphertext),
  ).catch(() => { throw new Error('The saved E.ON login could not be unlocked. Enter your E.ON credentials again.'); });
  try {
    return JSON.parse(new TextDecoder().decode(plaintext));
  } finally {
    new Uint8Array(plaintext).fill(0);
  }
}
