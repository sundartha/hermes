import assert from "node:assert/strict";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import request from "../gemeinsam/testserver-anfrage.mjs";

const HTTP_OK = 200;
const HTTP_OHNE_INHALT = 204;
const HTTP_WEITERLEITUNG = 302;

export const KAUF_COOKIE = "__Host-kauf";
export const ZUSTAND = "/api/self-service/state?sprache=de";
export const ZAHLUNGSSTATUS = "/api/self-service/billing/status?sprache=de";

export const ZIEL = Object.freeze({
  FERTIG: "/app?sub=ok",
  GLEICH: "/app?sub=pending",
  FEHLGESCHLAGEN: "/app?sub=failed",
  KONTO_VORHANDEN: "/app?sub=account_exists",
  ANMELDEN: "/auth/login",
});

export const kaufCookie = ({ sitzung }, geheimnis) => `${KAUF_COOKIE}=${encodeURIComponent(signValue(sitzung.id, geheimnis))}`;

const cookiesAus = (antwort) => (antwort.cookies ?? []).map((zeile) => zeile.split(";")[0]);

function sitzungAus(antwort) {
  const cookie = cookiesAus(antwort).find((einer) => einer.startsWith(`${SESSION_COOKIE_NAME}=`));
  return cookie === undefined || cookie === `${SESSION_COOKIE_NAME}=` ? null : cookie;
}

export async function rueckkehrAufrufen(basis, pfad, cookies) {
  const antwort = await request("GET", `${basis}${pfad}`, { cookie: cookies.join("; ") });
  return { status: antwort.status, ziel: antwort.location ?? null, sitzung: sitzungAus(antwort), setCookie: antwort.cookies ?? [], koerper: antwort.body };
}

export const zurueckkehren = (basis, { sitzung }, cookies = []) =>
  rueckkehrAufrufen(basis, `/api/self-service/billing/return?session_id=${encodeURIComponent(sitzung.id)}&plan=starter`, cookies);

export function leitetWeiter(antwort, ziel, grund) {
  assert.deepEqual({ status: antwort.status, ziel: antwort.ziel }, { status: HTTP_WEITERLEITUNG, ziel }, `${grund}, Antwort: ${antwort.koerper}`);
}

export function meldetAn(antwort, ziel = ZIEL.FERTIG) {
  leitetWeiter(antwort, ziel, "die Rückkehr vom Bezahlen führt den Käufer in sein neues Konto");
  assert.ok(antwort.sitzung, "der Browser, der bezahlt hat, ist danach angemeldet");
  return antwort.sitzung;
}

export function meldetNichtAn(antwort, ziel, grund) {
  leitetWeiter(antwort, ziel, grund);
  assert.equal(antwort.sitzung, null, `${grund}: keine Hermes-Sitzung`);
}

export function cookiesNach(antwort, vorher) {
  const behalten = new Map(vorher.map((cookie) => [cookie.split("=")[0], cookie]));
  for (const zeile of antwort.cookies ?? []) {
    const [cookie] = zeile.split(";");
    const [name] = cookie.split("=");
    if (/;\s*Max-Age=0\b/i.test(zeile)) behalten.delete(name);
    else behalten.set(name, cookie);
  }
  return [...behalten.values()];
}

export async function abmelden(basis, cookies) {
  const antwort = await request("POST", `${basis}/auth/logout`, { cookie: cookies.join("; ") });
  assert.ok([HTTP_OK, HTTP_OHNE_INHALT].includes(antwort.status), `die Abmeldung gelingt: ${antwort.status} ${antwort.body}`);
  return cookiesNach(antwort, cookies);
}

export async function ueberWorkosAnmelden(basis, anbieter, nutzer) {
  anbieter.meldetSichAn(nutzer);
  const start = await request("GET", `${basis}/auth/login`);
  const state = new URL(start.location).searchParams.get("state");
  const antwort = await request("GET", `${basis}/auth/callback?code=code_1&state=${encodeURIComponent(state)}`, {
    cookie: cookiesAus(start).join("; "),
  });
  assert.equal(antwort.status, HTTP_WEITERLEITUNG, `die Anmeldung über WorkOS gelingt: ${antwort.body}`);
  return sitzungAus(antwort);
}
