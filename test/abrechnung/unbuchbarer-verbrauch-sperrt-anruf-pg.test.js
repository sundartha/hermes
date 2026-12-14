import assert from "node:assert/strict";
import { test } from "node:test";

const { starteHermesMitPglite, LOGIN_SUB } = await import("./server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true, anrufstartAbgelehnt: true });
const { fristSignal } = await import("../gemeinsam/antwortfrist.mjs");

const ZAHLUNG_NOETIG = 402;
const NEGATIV_UNTER_HALBEM_CENT = -0.004;
const LOKAL = "http://127.0.0.1:";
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
    body: JSON.stringify({ to: "+4917312345682", objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  const { error } = await antwort.json();

  assert.equal(antwort.status, ZAHLUNG_NOETIG, `ein negativer gespeicherter Verbrauch muss mit 402 sperren, Antwort: ${error}`);
  assert.equal(
    error,
    "Your budget is locked: the usage total is unreadable. Please contact the operator.",
    "die Ablehnung nennt den Verbrauch unlesbar, auf Englisch",
  );
  assert.deepEqual(anbieterAufrufe, [], "kein Anruf beim Anbieter");
  await hermes.db.query(MANDANT_SETZEN_SQL, [tenantId]);
  assert.deepEqual((await hermes.db.query(RESERVEN_SQL, [tenantId])).rows, [], "keine Reserve in budget_reservierung");
});
