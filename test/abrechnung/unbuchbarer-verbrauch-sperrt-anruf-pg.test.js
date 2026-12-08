import assert from "node:assert/strict";
import { test } from "node:test";

const { starteHermesMitPglite, LOGIN_SUB } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true, anrufstartAbgelehnt: true });
const { localeFor } = await import("../../src/i18n/locales.ts");
const { nutzungAuffrischen } = await import("../../src/store.js");
const { DOMESTIC_TEST_NUMBER, TELNYX_TEST_PEER_NUMBER, TELNYX_TEST_SIGNATURE_HEADERS } = await import("../helpers.js");
const { fristSignal } = await import("../gemeinsam/antwortfrist.mjs");

const ZAHLUNG_NOETIG = 402;
const NEGATIV_UNTER_HALBEM_CENT = -0.004;
const LOKAL = "http://127.0.0.1:";
const KOSTENDECKE_LOGZEILE = "[inbound] kostendecke";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const VERBRAUCH_SETZEN_SQL = `INSERT INTO usage (tenant_id, cost_eur) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET cost_eur = EXCLUDED.cost_eur`;
const RESERVEN_SQL = "SELECT call_id FROM budget_reservierung WHERE tenant_id = $1";

function anbieterAufrufeMitschreiben(t) {
  const aufrufe = [];
  const bisher = globalThis.fetch;
  globalThis.fetch = (url, optionen) => {
    if (!String(url).startsWith(LOKAL)) aufrufe.push(String(url));
    return bisher(url, { ...optionen, signal: AbortSignal.any([fristSignal(), ...(optionen?.signal ? [optionen.signal] : [])]) });
  };
  t.after(() => {
    globalThis.fetch = bisher;
  });
  return aufrufe;
}

function eingehenderAnruf(hermes) {
  return hermes.anfrage("/voice/incoming", {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ From: TELNYX_TEST_PEER_NUMBER, To: DOMESTIC_TEST_NUMBER.e164, CallSid: "CAunbuchbar" }),
  });
}

function infoZeilenMitschreiben(t) {
  const zeilen = [];
  const bisher = console.log;
  t.mock.method(console, "log", (...teile) => {
    zeilen.push(teile.map(String).join(" "));
    bisher(...teile);
  });
  return zeilen;
}

test("Ausgehender Anruf eines Mandanten mit gespeichertem Verbrauch -0,004 Euro wird mit 402 unlesbar abgelehnt, ohne Anbieteraufruf und ohne Reserve", async (t) => {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.query(MANDANT_SETZEN_SQL, [tenantId]);
  await hermes.db.query(VERBRAUCH_SETZEN_SQL, [tenantId, NEGATIV_UNTER_HALBEM_CENT]);
  const anbieterAufrufe = anbieterAufrufeMitschreiben(t);

  const antwort = await hermes.anfrage("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: "+4917312345682", objective: "Termin vereinbaren" }),
  });
  const { error } = await antwort.json();

  assert.equal(antwort.status, ZAHLUNG_NOETIG, `ein negativer gespeicherter Verbrauch muss mit 402 sperren, Antwort: ${error}`);
  assert.equal(error, localeFor("de").gates.budgetUnreadable, "die Ablehnung nennt den Verbrauch unlesbar");
  assert.deepEqual(anbieterAufrufe, [], "kein Anruf beim Anbieter");
  await hermes.db.query(MANDANT_SETZEN_SQL, [tenantId]);
  assert.deepEqual((await hermes.db.query(RESERVEN_SQL, [tenantId])).rows, [], "keine Reserve in budget_reservierung");
});

test("Eingehender Anruf an die Nummer eines Mandanten mit gespeichertem Verbrauch -0,004 Euro wird nach dem Auffrischen der Instanz mit der Kostendecken-Abweisung beendet", async (t) => {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.query(MANDANT_SETZEN_SQL, [tenantId]);
  await hermes.db.query(VERBRAUCH_SETZEN_SQL, [tenantId, NEGATIV_UNTER_HALBEM_CENT]);
  assert.equal(await nutzungAuffrischen(tenantId), true, "die Instanz frischt den Verbrauch auf");
  anbieterAufrufeMitschreiben(t);
  const infoZeilen = infoZeilenMitschreiben(t);

  const antwort = await eingehenderAnruf(hermes);
  const texml = await antwort.text();

  assert.ok(infoZeilen.some((zeile) => zeile.includes(KOSTENDECKE_LOGZEILE)), `der eingehende Anruf muss mit der Kostendecken-Abweisung enden:\n${texml}`);
  assert.match(texml, /<Hangup\/>/, "die Abweisung legt auf");
});
