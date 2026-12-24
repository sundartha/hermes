import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";

const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";
const BILLED_MINUTES = 5;
const DOMESTIC_TARIFF_CENTS = 20;
const KEINE_CENT = 0;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const DOMESTIC_TO = "+4915112345678";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const SUMMARY = "Kurze Zusammenfassung.";
const TARIFF_ENV = { VOICE_TARIFF_DOMESTIC_CENTS: String(DOMESTIC_TARIFF_CENTS) };
const CALLER_LINES = [
  { role: "caller", text: "Guten Tag, ich moechte gerne einen Termin vereinbaren.", at: ANSWERED_AT },
  { role: "caller", text: "Am Donnerstag um zehn Uhr waere mir recht.", at: ANSWERED_AT },
];

const postStatus = async (srv, callId, callStatus) => {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: callStatus }),
  });
  assert.equal(res.status, HTTP_OK);
};

const meldungen = (store, callId) => store.notifications.filter((n) => n.callId === callId).length;
const speicherBis = (t, srv, erfuellt) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return erfuellt(stand) && stand;
  });
const warteAufMeldung = (t, srv, callId) => speicherBis(t, srv, (store) => meldungen(store, callId) > 0);
const anruf = async (srv, callId) => (await srv.leseSpeicher()).calls.find((call) => call.id === callId);

function beendeterAnruf(id, over = {}) {
  return seedCall({
    id,
    direction: "outbound",
    from: DOMESTIC_TEST_NUMBER.e164,
    to: DOMESTIC_TO,
    transcript: CALLER_LINES,
    ...over,
  });
}

async function starteMitGelingenderZusammenfassung(t, seed) {
  const modell = await starteGelingendesZusammenfassungsModell(SUMMARY);
  t.after(() => modell.close());
  return starteHermesAufPglite({ env: { ...TARIFF_ENV, ANTHROPIC_BASE_URL: modell.url }, seed });
}

const beantworteterAnruf = (id, over = {}) =>
  beendeterAnruf(id, { status: "completed", answeredAt: ANSWERED_AT, endedAt: ENDED_AT, ...over });

test("Abschluss einmal: zwei gleichzeitige und ein dritter completed-Status melden und buchen je genau einmal, failed meldet genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = seedState({
    calls: [beantworteterAnruf("abschluss_fertig"), beendeterAnruf("abschluss_fehl", { status: "active" })],
  });
  const srv = await starteMitGelingenderZusammenfassung(t, seed);
  try {
    await Promise.all([postStatus(srv, "abschluss_fertig", "completed"), postStatus(srv, "abschluss_fertig", "completed")]);
    await warteAufMeldung(t, srv, "abschluss_fertig");
    await postStatus(srv, "abschluss_fertig", "completed");
    await postStatus(srv, "abschluss_fehl", "failed");
    await warteAufMeldung(t, srv, "abschluss_fehl");
    await srv.abschlussAbwarten();

    const store = await srv.leseSpeicher();
    assert.equal(meldungen(store, "abschluss_fertig"), 1);
    assert.equal(meldungen(store, "abschluss_fehl"), 1);
    const { rows } = await srv.sql(MINUTEN_SQL, ["abschluss_fertig"]);
    assert.deepEqual(rows.map((zeile) => zeile.minuten), [BILLED_MINUTES], "genau ein Ereignis voice_minute mit allen Minuten");
    assert.equal(store.usage[BOOTSTRAP_TENANT_ID].costCents, KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
  } finally {
    await srv.stop();
  }
});

test("Posteingang: ein abgeschlossener Eingangsanruf mit Inhalt bekommt den Eintrag, ein gescheiterter nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const eingang = { direction: "inbound", from: DOMESTIC_TO, to: DOMESTIC_TEST_NUMBER.e164 };
  const seed = seedState({
    calls: [
      beantworteterAnruf("posteingang_fertig", eingang),
      beendeterAnruf("posteingang_fehl", { ...eingang, status: "active" }),
    ],
  });
  const srv = await starteMitGelingenderZusammenfassung(t, seed);
  try {
    await postStatus(srv, "posteingang_fertig", "completed");
    await postStatus(srv, "posteingang_fehl", "failed");
    await warteAufMeldung(t, srv, "posteingang_fertig");
    await warteAufMeldung(t, srv, "posteingang_fehl");
    await speicherBis(t, srv, (store) => store.calls.find((c) => c.id === "posteingang_fertig")?.inboxEntryAt);

    assert.ok((await anruf(srv, "posteingang_fertig")).inboxEntryAt, "completed mit Inhalt: Eintrag gesetzt");
    assert.ok(!(await anruf(srv, "posteingang_fehl")).inboxEntryAt, "failed: kein Eintrag");
  } finally {
    await srv.stop();
  }
});
