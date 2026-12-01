"use strict";
// node --test auth/test/*.test.js
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const {
  AuthError, parseAdminEmails, verifyIdToken, signSession, verifySession, parseCookies,
} = require("../firebase-auth");

const PROJECT = "demo-project";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const certs = { "kid-1": publicKey.export({ type: "spki", format: "pem" }) };
const now = 1_800_000_000;

function makeToken(overrides = {}, { kid = "kid-1", key = privateKey, alg = "RS256" } = {}) {
  const header = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    sub: "uid-123",
    iat: now - 10,
    auth_time: now - 10,
    exp: now + 3600,
    email: "Admin@Example.com",
    email_verified: true,
    firebase: { sign_in_provider: "google.com" },
    ...overrides,
  })).toString("base64url");
  const signature = crypto.sign("sha256", Buffer.from(`${header}.${payload}`), key).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

const verify = (token) => verifyIdToken(token, { projectId: PROJECT, certs, now });
const rejects = (token, pattern) => assert.throws(() => verify(token), (e) => e instanceof AuthError && pattern.test(e.message));

test("accepts a valid Google sign-in token", () => {
  assert.strictEqual(verify(makeToken()).email, "Admin@Example.com");
});

test("rejects tampered, foreign or invalid tokens", () => {
  const valid = makeToken();
  const [h, , s] = valid.split(".");
  const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(valid.split(".")[1], "base64url")), email: "evil@example.com" })).toString("base64url");
  rejects(`${h}.${forgedPayload}.${s}`, /signature/);
  rejects(makeToken({}, { key: crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }), /signature/);
  rejects(makeToken({}, { kid: "unknown" }), /key id/);
  rejects(makeToken({}, { alg: "HS256" }), /algorithm/);
  rejects(makeToken({ aud: "other-project" }), /another Firebase project/);
  rejects(makeToken({ iss: "https://securetoken.google.com/other-project" }), /issuer/);
  rejects(makeToken({ exp: now - 600 }), /expired/);
  rejects(makeToken({ iat: now + 3600 }), /future/);
  rejects(makeToken({ email_verified: false }), /not verified/);
  rejects(makeToken({ sub: "" }), /subject/);
  rejects("not-a-token", /malformed/);
  rejects("a.b.c", /malformed/);
});

test("refuses to verify without a project id", () => {
  assert.throws(() => verifyIdToken(makeToken(), { projectId: "", certs, now }), (e) => e.status === 503);
});

test("session cookie: valid, expired, tampered, other secret", () => {
  const value = signSession("admin@example.com", { secret: "s3cret", maxAgeSec: 60, now });
  assert.strictEqual(verifySession(value, { secret: "s3cret", now: now + 30 }), "admin@example.com");
  assert.strictEqual(verifySession(value, { secret: "s3cret", now: now + 61 }), null);
  assert.strictEqual(verifySession(value, { secret: "other", now }), null);
  const [body, mac] = value.split(".");
  const forged = Buffer.from(JSON.stringify({ e: "evil@example.com", x: now + 60 })).toString("base64url");
  assert.strictEqual(verifySession(`${forged}.${mac}`, { secret: "s3cret", now }), null);
  assert.strictEqual(verifySession(`${body}.`, { secret: "s3cret", now }), null);
  assert.strictEqual(verifySession("garbage", { secret: "s3cret", now }), null);
  assert.strictEqual(verifySession(undefined, { secret: "s3cret", now }), null);
});

test("admin list and cookie parsing", () => {
  assert.deepStrictEqual(parseAdminEmails(" A@x.com, b@Y.com;c@z.com\n"), ["a@x.com", "b@y.com", "c@z.com"]);
  assert.deepStrictEqual(parseAdminEmails(undefined), []);
  assert.deepStrictEqual(parseCookies("a=1; c9_session=x.y; bad=%E0%A4%A"), { a: "1", c9_session: "x.y" });
});
