import assert from "node:assert/strict";
import test from "node:test";

import { unvollstaendig } from "../../scripts/last/bestand-nachbau.mjs";
import { baueBestand, mailSql, pruefeOhneAbbild } from "./bestand-nachbau-hilfe.js";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const EXIT_SIGTERM = 143;
const KURZE_FRIST_S = "5";
const SIGNAL_WAEHREND_PG_DUMP_HAENGT = '"exec "*pg_dump*) echo "halbes Abbild"; kill -TERM "$PPID"; exec sleep 3600 ;;';

for (const { fall, gezaehlt, meldung } of [
  { fall: "alle 1000 Kunden mit je 50 Anrufen", gezaehlt: { kunden: 1000, ohneAnruf: 0, anrufe: 50_000 }, meldung: undefined },
  {
    fall: "fehlt ein Kunde",
    gezaehlt: { kunden: 999, ohneAnruf: 0, anrufe: 50_000 },
    meldung: "Der Bestand S1 ist nach Teil 0 unvollständig: 999 von 1000 Testkunden, davon 0 ohne Anruf, 50000 von 50000 Anrufen",
  },
  {
    fall: "hat ein Kunde keinen Anruf, obwohl die Summe stimmt",
    gezaehlt: { kunden: 1000, ohneAnruf: 1, anrufe: 50_000 },
    meldung: "Der Bestand S1 ist nach Teil 0 unvollständig: 1000 von 1000 Testkunden, davon 1 ohne Anruf, 50000 von 50000 Anrufen",
  },
  {
    fall: "fehlt ein einziger Anruf",
    gezaehlt: { kunden: 1000, ohneAnruf: 0, anrufe: 49_999 },
    meldung: "Der Bestand S1 ist nach Teil 0 unvollständig: 1000 von 1000 Testkunden, davon 0 ohne Anruf, 49999 von 50000 Anrufen",
  },
]) {
  test(`Zählung des Bestands S1, ${fall}: ${meldung ? "die Meldung nennt Ist und Soll" : "nichts fehlt"}`, () => {
    assert.equal(unvollstaendig(gezaehlt, { stufe: "S1", sollKunden: 1000, wann: "nach Teil 0" }), meldung);
  });
}

test("Bestand im Nachbau: fehlt ein Kunde, gibt es kein Abbild, und Protokoll und Zusammenfassung nennen Ist und Soll", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const lauf = await baueBestand(t, { auftrag: { danach: ["DELETE FROM call WHERE tenant_id = 'bestand-7'", "DELETE FROM account WHERE tenant_id = 'bestand-7'"] } });
  assert.notEqual(lauf.status, 0, `ein unvollständiger Bestand ist kein Erfolg:\n${lauf.ausgabe}`);
  pruefeOhneAbbild(lauf);
  assert.match(lauf.ausgabe, /\b999 von 1000 Testkunden/);
  assert.match(lauf.zusammenfassung, /\b999 von 1000 Testkunden/);
});

const OFFENE_ARBEIT = [
  { was: "laufende Anrufe", wort: "laufend", anzahl: 2, sql: "SELECT set_config('app.current_tenant', 'bestand-1', false); UPDATE call SET status = 'active', ended_at = NULL WHERE id IN ('bestand-1-anruf-1', 'bestand-1-anruf-2')" },
  { was: "Anrufe mit offener Auswertung", wort: "Auswertung", anzahl: 3, sql: "UPDATE call SET auswertung = 'offen' WHERE id IN ('bestand-2-anruf-1', 'bestand-2-anruf-2', 'bestand-2-anruf-3')" },
  {
    was: "Fristen, zwei davon von den laufenden Anrufen",
    wort: "anruf_frist",
    anzahl: 6,
    sql: "INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) SELECT 'bestand-3-anruf-' || n, 'abfrage', 'bestand-3', '2100-01-01' FROM generate_series(1, 4) n",
  },
  {
    was: "Auflegeaufträge",
    wort: "leitung_auflegen",
    anzahl: 5,
    sql: "INSERT INTO leitung_auflegen (leitung, weg, call_id, tenant_id, faellig_um) SELECT 'leitung-' || n, 'callControl', 'bestand-4-anruf-' || n, 'bestand-4', '2100-01-01' FROM generate_series(1, 5) n",
  },
  { was: "vorgemerkte Löschungen bei ElevenLabs", wort: "anruf_kosten", anzahl: 7, sql: "UPDATE anruf_kosten SET elevenlabs_loeschen_offen = true WHERE call_id IN (SELECT 'bestand-5-anruf-' || n FROM generate_series(1, 7) n)" },
  { was: "Kundenmails, freigegeben und nicht verschickt", wort: "mail", anzahl: 8, sql: mailSql({ kunde: 6, werte: "now()", anzahl: 8 }) },
];

test("Bestand im Nachbau: wird die Nacharbeit in der Frist nicht fertig, gibt es kein Abbild, und die Meldung nennt jede offene Art mit ihrer Zahl", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const lauf = await baueBestand(t, { auftrag: { danach: OFFENE_ARBEIT.map(({ sql }) => sql) }, schalter: ["--nacharbeit-frist-s", KURZE_FRIST_S] });
  assert.notEqual(lauf.status, 0, `offene Arbeit ist kein Erfolg:\n${lauf.ausgabe}`);
  pruefeOhneAbbild(lauf);
  for (const { was, wort, anzahl } of OFFENE_ARBEIT) {
    assert.match(lauf.ausgabe, new RegExp(`\\b${anzahl}\\b[^\\d\\n]*${wort}|${wort}[^\\d\\n]*\\b${anzahl}\\b`, "i"), `die Meldung nennt ${anzahl} ${was} mit dem Wort „${wort}“`);
  }
});

const ABBRUECHE = [
  { wann: "während der Last", auftrag: { bricht: true } },
  { wann: "während des Ablegens", eingriff: () => SIGNAL_WAEHREND_PG_DUMP_HAENGT },
];

for (const { wann, auftrag, eingriff } of ABBRUECHE) {
  test(`Bestand im Nachbau: SIGTERM ${wann} endet mit 143, ohne Container und ohne halbes Abbild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (ohneDocker(t)) return;
    const lauf = await baueBestand(t, { auftrag, docker: echtesDockerMitEingriff(t, eingriff) });
    assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
    pruefeOhneAbbild(lauf);
  });
}
