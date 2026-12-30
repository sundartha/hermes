import assert from "node:assert/strict";
import { test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { DOMESTIC_TEST_NUMBER, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const ZEITGRENZE_MS = 120_000;
const SITZUNG_GUELTIG_MS = 3_600_000;

const LOGIN_SUB = "sub-sitzung-test-uhr";
const SITZUNG = "sitzung-ablauf-test-uhr";
const ANRUF_FUER_DEN_STARTWERT = "call_sitzung_startwert";
const GESCHUETZTE_ROUTE = "/api/self-service/state";

const bestand = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", idpSubject: LOGIN_SUB }],
    calls: [seedCall({ id: ANRUF_FUER_DEN_STARTWERT, from: DOMESTIC_TEST_NUMBER.e164, to: "+4915112345678" })],
  });

const umgebung = () => ({
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.sitzung.invalid",
});

async function zeitpunktEinesHinweises(t, srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF_FUER_DEN_STARTWERT}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "busy" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const stand = await srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    return (zustand.notifications ?? []).some((eintrag) => eintrag.callId === ANRUF_FUER_DEN_STARTWERT) && zustand;
  });
  return Date.parse(stand.notifications.find((eintrag) => eintrag.callId === ANRUF_FUER_DEN_STARTWERT).at);
}

async function meldeAnBis(srv, ablaufMs) {
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'owner')", [
    LOGIN_SUB,
    BOOTSTRAP_TENANT_ID,
    "kunde@sitzung.invalid",
  ]);
  await srv.sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, $4::timestamptz)", [
    SITZUNG,
    LOGIN_SUB,
    BOOTSTRAP_TENANT_ID,
    new Date(ablaufMs).toISOString(),
  ]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(SITZUNG, WEB_SITZUNGS_GEHEIMNIS))}`;
}

const rufeGeschuetzteRouteAuf = (srv, cookie) =>
  abrufMitFrist(`${srv.localUrl}${GESCHUETZTE_ROUTE}`, { headers: { cookie } });

test("sitzung-ablauf-folgt-der-test-uhr: bei angehaltener Uhr gilt die Sitzung 1 ms vor ihrem Ablauf noch und ist genau am Ablauf abgewiesen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: umgebung(), seed: bestand() });
  try {
    await uhrAnhalten(srv);
    const angehaltenUm = await zeitpunktEinesHinweises(t, srv);
    const cookie = await meldeAnBis(srv, angehaltenUm + SITZUNG_GUELTIG_MS);

    await uhrVorstellen(srv, SITZUNG_GUELTIG_MS - 1);
    const kurzVorAblauf = await rufeGeschuetzteRouteAuf(srv, cookie);
    assert.equal(
      kurzVorAblauf.status,
      HTTP_OK,
      "1 ms vor expires_at lässt webAuthMw die Sitzung noch durch (Vergleich expires_at <= jetzt in resolveWebSession, src/kundenkonto/web-auth.js)",
    );

    await uhrVorstellen(srv, 1);
    const amAblauf = await rufeGeschuetzteRouteAuf(srv, cookie);
    assert.equal(
      amAblauf.status,
      HTTP_UNAUTHORIZED,
      "die Sitzungsprüfung in src/kundenkonto/web-auth.js liest die Uhr aus der Zeitquelle: unter angehaltener und bis genau " +
        `expires_at (${new Date(angehaltenUm + SITZUNG_GUELTIG_MS).toISOString()}) vorgestellter Test-Uhr weist webAuthMw die Sitzung mit 401 ab`,
    );
  } finally {
    await srv.stop();
  }
});
