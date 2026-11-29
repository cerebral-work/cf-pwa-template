import { createRemoteJWKSet, jwtVerify } from "jose";
import { extractCfAccessToken, parseEmail, type UserEmail } from "../../src/domain/identity";

/**
 * Cloudflare Access JWT verification — defense-in-depth adapter over Wave-0 `src/domain/identity`.
 */

export interface Env {
  BUCKET?: R2Bucket;
  DB?: D1Database;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  DEV_EMAIL?: string;
}

export interface AccessData extends Record<string, unknown> {
  email: UserEmail;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function jwksFor(teamDomain: string) {
  const existing = jwksCache.get(teamDomain);
  if (existing) {
    return existing;
  }
  const created = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
  jwksCache.set(teamDomain, created);
  return created;
}

export async function verifiedEmail(request: Request, env: Env): Promise<UserEmail | null> {
  const host = request.headers.get("Host") ?? "";
  if (env.DEV_EMAIL && (host.includes("localhost") || host.includes("127.0.0.1"))) {
    const devParsed = parseEmail(env.DEV_EMAIL);
    return devParsed.ok ? devParsed.value : null;
  }

  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) {
    return null;
  }

  const tokenResult = extractCfAccessToken(
    request.headers.get("Cf-Access-Jwt-Assertion"),
    request.headers.get("Cookie"),
  );
  if (!tokenResult.ok) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(tokenResult.value, jwksFor(env.ACCESS_TEAM_DOMAIN), {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
    });
    const parsedEmail = parseEmail(payload["email"]);
    return parsedEmail.ok ? parsedEmail.value : null;
  } catch {
    return null;
  }
}
