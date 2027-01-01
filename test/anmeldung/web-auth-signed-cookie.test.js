import { test } from "node:test";
import assert from "node:assert/strict";
import { signValue, readSignedCookie } from "../../src/kundenkonto/eingang.ts";

const SECRET = "test-session-secret-readsignedcookie";

function fakeReqWithCookie(name, rawValue) {
  return { headers: { cookie: `${name}=${encodeURIComponent(rawValue)}` } };
}

test("readSignedCookie: Cookie fehlt komplett -> null", () => {
  const req = { headers: {} };
  assert.equal(readSignedCookie(req, "session", SECRET), null);
});

test("readSignedCookie: anderer Cookie-Name gesetzt, gesuchter fehlt -> null", () => {
  const req = fakeReqWithCookie("oauth_state", signValue("wert", SECRET));
  assert.equal(readSignedCookie(req, "session", SECRET), null);
});

test("readSignedCookie: vorhanden, mit ANDEREM Secret signiert -> null", () => {
  const req = fakeReqWithCookie("session", signValue("sess123", "anderes-secret"));
  assert.equal(readSignedCookie(req, "session", SECRET), null);
});

test("readSignedCookie: korrekt signiert -> liefert den urspruenglichen Wert", () => {
  const req = fakeReqWithCookie("session", signValue("sess123", SECRET));
  assert.equal(readSignedCookie(req, "session", SECRET), "sess123");
});

test("Ein Cookie mit kaputter Prozentkodierung gilt als nicht vorhanden, statt die Anfrage scheitern zu lassen", () => {
  const req = { headers: { cookie: "session=%E0%A4%A" } };
  assert.equal(readSignedCookie(req, "session", SECRET), null);
});
