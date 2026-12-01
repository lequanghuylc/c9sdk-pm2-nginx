"use strict";
/**
 * Firebase ID token verification + signed session cookies for the c9-auth service.
 * No dependencies: Firebase ID tokens are RS256 JWTs signed with Google keys published at
 * FIREBASE_CERTS_URL, so no service account / Admin SDK is needed (only the project id).
 * https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
 */
const crypto = require("crypto");

const GOOGLE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const CLOCK_SKEW_SEC = 300;

class AuthError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
}

const nowSec = () => Math.floor(Date.now() / 1000);
const decodeJson = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** "a@x.com, B@y.com b2@y.com" -> ["a@x.com", "b@y.com", "b2@y.com"] */
function parseAdminEmails(value) {
  return String(value || "")
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** Google public keys (kid -> x509 PEM), cached as long as Cache-Control allows. */
function createCertStore(url = process.env.FIREBASE_CERTS_URL || GOOGLE_CERTS_URL) {
  let cache = { certs: null, expires: 0 };
  return async function getCerts() {
    if (cache.certs && Date.now() < cache.expires) return cache.certs;
    const res = await fetch(url);
    if (!res.ok) throw new AuthError(`cannot load Google public keys (HTTP ${res.status})`, 503);
    const maxAge = /max-age=(\d+)/.exec(res.headers.get("cache-control") || "");
    cache = { certs: await res.json(), expires: Date.now() + (maxAge ? Number(maxAge[1]) : 3600) * 1000 };
    return cache.certs;
  };
}

/**
 * Verifies a Firebase ID token and returns its payload.
 * certs: { [kid]: PEM certificate or public key }
 */
function verifyIdToken(token, { projectId, certs, now = nowSec() }) {
  if (!projectId) throw new AuthError("FIREBASE_PROJECT_ID is not configured", 503);
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new AuthError("malformed token");

  let header, payload;
  try {
    header = decodeJson(parts[0]);
    payload = decodeJson(parts[1]);
  } catch {
    throw new AuthError("malformed token");
  }
  if (header.alg !== "RS256") throw new AuthError("unexpected token algorithm");
  const pem = certs && certs[header.kid];
  if (!pem) throw new AuthError("unknown token key id");

  const signedData = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  if (!crypto.verify("sha256", signedData, crypto.createPublicKey(pem), signature)) {
    throw new AuthError("invalid token signature");
  }

  if (payload.aud !== projectId) throw new AuthError("token is for another Firebase project");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new AuthError("unexpected token issuer");
  if (typeof payload.sub !== "string" || !payload.sub) throw new AuthError("token has no subject");
  if (!(payload.exp > now - CLOCK_SKEW_SEC)) throw new AuthError("token expired");
  if (!(payload.iat <= now + CLOCK_SKEW_SEC)) throw new AuthError("token issued in the future");
  if (payload.auth_time !== undefined && !(payload.auth_time <= now + CLOCK_SKEW_SEC)) {
    throw new AuthError("token authenticated in the future");
  }
  if (!payload.email || payload.email_verified !== true) throw new AuthError("email is not verified");
  return payload;
}

/** session cookie value: base64url(json) + "." + base64url(hmac) */
function signSession(email, { secret, maxAgeSec, now = nowSec() }) {
  const body = Buffer.from(JSON.stringify({ e: email, x: now + maxAgeSec })).toString("base64url");
  const mac = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/** returns the email of a valid, unexpired session cookie, or null */
function verifySession(value, { secret, now = nowSec() }) {
  const [body, mac] = String(value || "").split(".");
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const { e, x } = decodeJson(body);
    return typeof e === "string" && typeof x === "number" && x > now ? e : null;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    try {
      cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // ignore malformed cookies (they may belong to the main app)
    }
  }
  return cookies;
}

module.exports = {
  AuthError,
  GOOGLE_CERTS_URL,
  parseAdminEmails,
  createCertStore,
  verifyIdToken,
  signSession,
  verifySession,
  parseCookies,
};
