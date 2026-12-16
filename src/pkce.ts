// NEW: the secret pair that makes sign-in safe (the standard "PKCE" way).
// The extension keeps the verifier to itself and only shows the website its fingerprint (the challenge).
// When the one-time code comes back, the server only swaps it for a token if the verifier matches,
// so a code copied by someone else (from a browser history or a link) is useless to them.
import { createHash, randomBytes } from 'crypto';

// NEW: base64url without "=" padding (safe in a link)
function base64url(bytes: Buffer): string {
	return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// NEW: 64 random characters, kept by the extension only
export function makeVerifier(): string {
	return base64url(randomBytes(48));
}

// NEW: the "S256" challenge: base64url(sha256(verifier)), always 43 characters
export function challengeOf(verifier: string): string {
	return base64url(createHash('sha256').update(verifier).digest());
}

// NEW: a random value that must come back with the code, so a link we didn't start is refused
export function makeState(): string {
	return base64url(randomBytes(24));
}
