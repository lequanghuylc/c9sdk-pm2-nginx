"use strict";
/**
 * c9-auth: Google sign-in (Firebase Authentication) in front of the Cloud9 IDE.
 * Used when C9_AUTH=firebase. nginx asks it, for every request to the IDE, whether the
 * session cookie is valid (auth_request); the IDE itself then runs without basic auth and
 * only listens on 127.0.0.1.
 *
 *   GET  <prefix>/login           login page (Firebase JS SDK, "Sign in with Google")
 *   POST <prefix>/__auth/session  {idToken} -> verifies it, checks C9_ADMIN_EMAILS, sets the cookie
 *   GET  <prefix>/__auth/check    204 when the session cookie is valid, 401 otherwise (nginx only)
 *   GET  <prefix>/logout          clears the cookie
 *
 * Env: FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN (default <project>.firebaseapp.com),
 *      FIREBASE_PROJECT_ID, C9_ADMIN_EMAILS (comma separated), C9_AUTH_SESSION_DAYS (default 7),
 *      C9_AUTH_SESSION_SECRET (default: random, kept in C9_AUTH_SECRET_FILE), C9_SUB_PATH (/ide)
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const {
  AuthError, parseAdminEmails, createCertStore, verifyIdToken, signSession, verifySession, parseCookies,
} = require("./firebase-auth");

const PORT = Number(process.env.C9_AUTH_PORT) || 3398;
const HOST = "127.0.0.1"; // only nginx talks to this service
const COOKIE = "c9_session";
const PREFIX = "/" + (process.env.C9_SUB_PATH || "/ide").trim().replace(/^\/+|\/+$/g, "");

const config = {
  apiKey: process.env.FIREBASE_API_KEY || "",
  projectId: process.env.FIREBASE_PROJECT_ID || "",
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || (process.env.FIREBASE_PROJECT_ID ? `${process.env.FIREBASE_PROJECT_ID}.firebaseapp.com` : ""),
};
const admins = parseAdminEmails(process.env.C9_ADMIN_EMAILS);
const sessionMaxAge = Math.round((Number(process.env.C9_AUTH_SESSION_DAYS) || 7) * 86400);
const getCerts = createCertStore();
const loginTemplate = fs.readFileSync(path.join(__dirname, "login.html"), "utf8");

const configErrors = [
  !config.projectId && "FIREBASE_PROJECT_ID",
  !config.apiKey && "FIREBASE_API_KEY",
  !admins.length && "C9_ADMIN_EMAILS",
].filter(Boolean);

/** session secret: env, or a random one kept on disk so restarts don't log everybody out */
function loadSecret() {
  if (process.env.C9_AUTH_SESSION_SECRET) return process.env.C9_AUTH_SESSION_SECRET;
  const file = process.env.C9_AUTH_SECRET_FILE || "/root/.c9/auth-session-secret";
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {}
  const secret = crypto.randomBytes(48).toString("base64url");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret + "\n", { mode: 0o600 });
  return secret;
}
const secret = loadSecret();

const log = (...args) => console.log(new Date().toISOString(), ...args);
const clientIp = (req) => req.headers["x-real-ip"] || req.socket.remoteAddress;
const isHttps = (req) =>
  [req.headers["x-forwarded-proto"], req.headers["x-original-forwarded-proto"]].some((p) => String(p || "").split(",")[0].trim() === "https");

function cookieHeader(req, value, maxAge) {
  return `${COOKIE}=${value}; Path=${PREFIX}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isHttps(req) ? "; Secure" : ""}`;
}

function currentUser(req) {
  const email = verifySession(parseCookies(req.headers.cookie)[COOKIE], { secret });
  // re-check the list on every request: removing an email from C9_ADMIN_EMAILS revokes access
  return email && admins.includes(email) ? email : null;
}

function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new AuthError("request too large", 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new AuthError("invalid JSON", 400));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, body, headers = {}) {
  const isJson = body && typeof body === "object";
  res.writeHead(status, {
    "Cache-Control": "no-store",
    ...(isJson ? { "Content-Type": "application/json" } : body ? { "Content-Type": "text/html; charset=utf-8" } : {}),
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body || "");
}

function loginPage({ fallback }) {
  const pageConfig = { firebase: config, prefix: PREFIX, fallback, configErrors };
  // safe inside <script>: no "</script>" or "<!--" can come out of JSON.stringify after this
  const json = JSON.stringify(pageConfig).replace(/</g, "\\u003c");
  return loginTemplate.replace("__C9_AUTH_CONFIG__", json);
}

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname;

  if (route === `${PREFIX}/__auth/check`) {
    const email = currentUser(req);
    return email ? send(res, 204, null, { "X-C9-User": email }) : send(res, 401);
  }

  if (route === `${PREFIX}/__auth/session` && req.method === "POST") {
    if (configErrors.length) throw new AuthError(`c9-auth is not configured: missing ${configErrors.join(", ")}`, 503);
    const { idToken } = await readJson(req);
    const payload = verifyIdToken(idToken, { projectId: config.projectId, certs: await getCerts() });
    const email = String(payload.email).toLowerCase();
    if (!admins.includes(email)) {
      log(`login refused: ${email} is not in C9_ADMIN_EMAILS (ip ${clientIp(req)})`);
      throw new AuthError(`${email} is not allowed to use this IDE`, 403);
    }
    log(`login: ${email} (ip ${clientIp(req)})`);
    return send(res, 204, null, { "Set-Cookie": cookieHeader(req, signSession(email, { secret, maxAgeSec: sessionMaxAge }), sessionMaxAge) });
  }

  if (route === `${PREFIX}/logout`) {
    return send(res, 302, null, { "Set-Cookie": cookieHeader(req, "", 0), Location: `${PREFIX}/login?signedout=1` });
  }

  // nginx serves the login page in place of any IDE url without a valid session (status 401).
  // Only for page loads: XHR/POST/websocket requests of an expired session get a plain 401.
  if (req.headers["x-c9-auth-fallback"] === "1") {
    const method = req.headers["x-c9-auth-method"] || req.method;
    const wantsHtml = /text\/html/.test(req.headers.accept || "");
    return method === "GET" && wantsHtml
      ? send(res, 401, loginPage({ fallback: true }))
      : send(res, 401, { error: "not signed in" });
  }
  if (req.method === "GET" && route === `${PREFIX}/login`) {
    return send(res, 200, loginPage({ fallback: false }));
  }

  return send(res, 404, { error: "not found" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    const status = error instanceof AuthError ? error.status : 500;
    if (!(error instanceof AuthError)) log("error:", error);
    else if (status !== 403) log(`auth error (${status}): ${error.message} (ip ${clientIp(req)})`);
    if (!res.headersSent) send(res, status, { error: error.message });
  });
});

server.listen(PORT, HOST, () => {
  log(`c9-auth listening on ${HOST}:${PORT}, prefix ${PREFIX}, ${admins.length} admin(s), session ${sessionMaxAge / 86400} day(s)`);
  if (configErrors.length) log(`WARNING: missing ${configErrors.join(", ")} - nobody can sign in until it is set`);
});
