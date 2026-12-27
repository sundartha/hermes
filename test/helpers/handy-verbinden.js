import assert from "node:assert/strict";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const ABGEWIESEN_TEXML = '<?xml version="1.0" encoding="UTF-8"?><Response><Reject reason="busy"/></Response>';

export const KLICK_PFAD = "/api/self-service/private-number/connect";
const BESTAETIGEN_PFAD = "/api/self-service/private-number/confirm";
const ENTFERNEN_PFAD = "/api/self-service/private-number/remove";
export const ABGEWIESEN = "abgewiesen";
export const GESPRAECH = "gespraech";
export const ANSAGE = "ansage";

export const HANDY_UMGEBUNG = Object.freeze({
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.handy.invalid",
});

export async function anmeldenAls(sql, tenantId) {
  const sub = `sub-${tenantId}`;
  const sitzung = `sitzung-${tenantId}`;
  await sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'user')", [sub, tenantId, `${tenantId}@handy.invalid`]);
  await sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [sitzung, sub, tenantId]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function sendeOhneKoerper(srv, cookie, pfad) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: cookie ? { cookie } : {} });
  const text = await antwort.text();
  return { status: antwort.status, text };
}

export const klicke = (srv, cookie) => sendeOhneKoerper(srv, cookie, KLICK_PFAD);
export const entferne = (srv, cookie) => sendeOhneKoerper(srv, cookie, ENTFERNEN_PFAD);

export async function fensterOeffnen(srv, cookie) {
  const { status, text } = await klicke(srv, cookie);
  assert.equal(status, HTTP_OK, `der Klick auf „Mein Handy verbinden“ gelingt: ${text}`);
  assert.deepEqual(JSON.parse(text), { ok: true });
}

export async function sendeAlsKunde(srv, cookie, { pfad, koerper }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie && { cookie }) },
    body: JSON.stringify(koerper),
  });
  const text = await antwort.text();
  return { status: antwort.status, text };
}

export const bestaetige = (srv, cookie, koerper) => sendeAlsKunde(srv, cookie, { pfad: BESTAETIGEN_PFAD, koerper });

export async function kundenbereich(srv, cookie) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/state`, { headers: { cookie } });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}

export async function gemerkt(srv, cookie) {
  const { handyFenster } = await kundenbereich(srv, cookie);
  assert.notEqual(handyFenster, undefined, "der Kundenbereich nennt handyFenster");
  return handyFenster && { stand: handyFenster.stand, nummer: handyFenster.nummer };
}

function ausgang(texml) {
  if (texml === ABGEWIESEN_TEXML) return ABGEWIESEN;
  if (texml.includes("<Dial")) return GESPRAECH;
  if (/<Say\b.*<Hangup\/>/s.test(texml)) return ANSAGE;
  return texml;
}

let anrufZaehler = 0;

export async function rufeAn(srv, { von, an, callSid = `CA-handy-${(anrufZaehler += 1)}` }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: callSid, From: von, To: an }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const typ = antwort.headers.get("content-type") ?? "";
  assert.ok(typ.startsWith("text/xml"), `Telnyx erkennt die Antwort nur als text/xml, Content-Type war: "${typ}"`);
  return ausgang(await antwort.text());
}
