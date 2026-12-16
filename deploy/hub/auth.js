// Cloudflare Access signs every request it lets through. Anything without that signature is refused,
// so a mistake in the dashboard cannot leave the server open.
import { createRemoteJWKSet, jwtVerify } from 'jose';

// `ownerEmail` is a second lock: even if the Access rule lets someone else in, only this person gets through.
export function accessVerifier({ teamDomain, audience, ownerEmail, keys }) {
  if (!teamDomain || !audience) throw new Error('TEAM_DOMAIN and ACCESS_AUD must both be set.');
  const owner = ownerEmail?.trim().toLowerCase();
  const issuer = teamDomain.replace(/\/+$/, '');
  keys ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async request => {
    const token = request.headers['cf-access-jwt-assertion'];
    if (!token) return false;
    try {
      const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp'] });
      if (!owner) return true;
      if (typeof payload.email === 'string' && payload.email.toLowerCase() === owner) return true;
      // No addresses in the log, only which of the two it was.
      console.error(payload.email ? 'Refused: signed in with an email that is not OWNER_EMAIL.' :
        'Refused: the signed token has no email, and OWNER_EMAIL is set.');
      return false;
    } catch {
      return false;
    }
  };
}
