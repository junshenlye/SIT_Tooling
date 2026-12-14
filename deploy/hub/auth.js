// Cloudflare Access signs every request it lets through. Anything without that signature is refused,
// so a mistake in the dashboard cannot leave the server open.
import { createRemoteJWKSet, jwtVerify } from 'jose';

export function accessVerifier({ teamDomain, audience, keys }) {
  if (!teamDomain || !audience) throw new Error('TEAM_DOMAIN and ACCESS_AUD must both be set.');
  const issuer = teamDomain.replace(/\/+$/, '');
  keys ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  return async request => {
    const token = request.headers['cf-access-jwt-assertion'];
    if (!token) return false;
    try {
      await jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp'] });
      return true;
    } catch {
      return false;
    }
  };
}
