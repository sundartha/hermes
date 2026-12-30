import assert from "node:assert/strict";
import test from "node:test";

import { baueBestand, mailSql, pruefeOhneAbbild } from "./bestand-nachbau-hilfe.js";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const EXIT_SIGTERM = 143;
const KURZE_FRIST_S = "5";
const SIGNAL_WAEHREND_PG_DUMP_HAENGT = '"exec "*pg_dump*) echo "halbes Abbild"; kill -TERM "$PPID"; exec sleep 3600 ;;';

const UNVOLLSTAENDIG = [
  { fall: "fehlt ein Kunde", danach: ["DELETE FROM call WHERE tenant_id = 'bestand-7'", "DELETE FROM account WHERE tenant_id = 'bestand-7'"], nennt: [/\b999\b/, /\b1000\b/] },
  { fall: "hat ein Kunde keinen Anruf, obwohl die Summe stimmt", danach: ["UPDATE call SET tenant_id = 'bestand-8' WHERE tenant_id = 'bestand-7'"], nennt: [/ohne Anruf\D*\b1\b|\b1\b[^\d\n]*ohne Anruf/i] },
  { fall: "fehlt ein einziger Anruf", danach: ["DELETE FROM call WHERE id = 'bestand-7-anruf-3'"], nennt: [/\b49999\b/, /\b50000\b/] },
];

for (const { fall, danach, nennt } of UNVOLLSTAENDIG) {
  test(`Bestand im Nachbau: ${fall}, gibt es kein Abbild, und Protokoll und Zusammenfassung nennen Ist und Soll`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (ohneDocker(t)) return;
    const lauf = await baueBestand(t, { auftrag: { danach } });
    assert.notEqual(lauf.status, 0, `ein unvollständiger Bestand ist kein Erfolg:\n${lauf.ausgabe}`);
    pruefeOhneAbbild(lauf);
    for (const [ort, text] of Object.entries({ Protokoll: lauf.ausgabe, Zusammenfassung: lauf.zusammenfassung })) {
      for (const zahl of nennt) assert.match(text.replace(/(\d)\.(?=\d{3}\b)/g, "$1"), zahl, `${ort} nennt ${zahl}`);
    }
  });
}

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
