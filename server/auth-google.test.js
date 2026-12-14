import test from "node:test";
import assert from "node:assert/strict";

process.env.AUTH_SECRET ||= "test-auth-secret-for-unit-tests-only-32bytes";

const {
  pkceChallenge,
  safeOauthNext,
  signOauthState,
  verifyOauthState,
} = await import("./auth.js");

test("safeOauthNext allows internal routes and blocks open redirects", () => {
  assert.equal(safeOauthNext("/checkout"), "/checkout");
  assert.equal(safeOauthNext("/product/377?variant=abc"), "/product/377?variant=abc");
  assert.equal(safeOauthNext("https://evil.example"), "/users");
  assert.equal(safeOauthNext("//evil.example/path"), "/users");
  assert.equal(safeOauthNext("/api/auth/logout"), "/users");
  assert.equal(safeOauthNext(""), "/users");
  assert.equal(safeOauthNext(null), "/users");
});

test("signOauthState and verifyOauthState validate integrity and expiry", () => {
  const payload = {
    state: "abc123",
    verifier: "verifier456",
    next: "/cart",
    exp: Date.now() + 60_000,
  };
  const signed = signOauthState(payload);
  assert.deepEqual(verifyOauthState(signed), payload);

  // Tampered signature must fail
  assert.equal(verifyOauthState(signed.slice(0, -2) + "xx"), null);

  // Expired token must fail
  const expired = signOauthState({ ...payload, exp: Date.now() - 1000 });
  assert.equal(verifyOauthState(expired), null);
});

test("pkceChallenge matches RFC 7636 S256 test vector", () => {
  assert.equal(
    pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});
