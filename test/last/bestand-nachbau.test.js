import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { baueBestand, mailSql, PROGRAMM, pruefeOhneAbbild } from "./bestand-nachbau-hilfe.js";
import { antworteMit, starteEmpfaenger } from "./ersatz-starten.js";
import { dockerMitschrift, echtesDockerMitEingriff, nachbauBisZumEnde, ohneDocker } from "./nachbau-hilfe.js";
import { kundinRuftAn } from "./nachbau-kundin.js";

const ZEITGRENZE_MS = 600_000;
const HTTP_NICHT_GEFUNDEN = 404;
const KURZES_GESPRAECH_MS = 2000;
const KUNDE_ECHT = "k6-bestand-0@last.invalid";
const GESPRAECHE = "/v1/convai/conversations/";
const PROBE_GESPRAECH = "conv_probe_nach_dem_abbild";
const STARTET_CONTAINER = /^(run|create|start)\b/m;
const STAPELZEILE = /^\s+at .+:\d+:\d+\)?$/m;

const frueher = (spalte, dauer) => `to_char((${spalte}::timestamptz - interval '${dauer}') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const KOSTENLAUF_NIMMT_DEN_ANRUF_SOFORT = `UPDATE call SET answered_at = ${frueher("answered_at", "3 minutes")}, ended_at = ${frueher("ended_at", "3 minutes")} WHERE elevenlabs_conversation_id IS NOT NULL`;
const INHALT_SQL = `SELECT (SELECT count(*)::int FROM account WHERE email ~ '^k6-bestand-[0-9]+@last\\.invalid$') AS kunden,
  (SELECT count(*)::int FROM call) AS anrufe,
  (SELECT max(name) FROM schema_migrations) AS migration,
  (SELECT count(*)::int FROM call WHERE status = 'active' OR auswertung = 'offen') AS unfertig,
  (SELECT count(*)::int FROM call WHERE NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE call_id = call.id)) AS ohne_beleg,
  (SELECT count(*)::int FROM anruf_frist) AS fristen,
  (SELECT count(*)::int FROM leitung_auflegen) AS auflegen,
  (SELECT count(*)::int FROM kundenmail WHERE freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL) AS offene_mails`;
const MAILS_SQL = `SELECT array_agg(anlass ORDER BY anlass) AS versendet FROM kundenmail
  WHERE versendet_at IS NOT NULL AND anbieter_kennung IS NOT NULL AND empfaenger = '${KUNDE_ECHT}'`;
const MAILS_DIE_NIE_HINAUSGEHEN = [mailSql({ kunde: 1, spalten: "freigegeben_at, entfallen_at", werte: "now(), now()" }), mailSql({ kunde: 2 })];
const PROBE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at, elevenlabs_conversation_id)
  SELECT 'probe', tenant_id, 'probe', 'outbound', 'completed', ${frueher("now()", "121 seconds")}, ${frueher("now()", "121 seconds")}, ${frueher("now()", "121 seconds")}, '${PROBE_GESPRAECH}'
  FROM account WHERE email = '${KUNDE_ECHT}'`;

const abfrage = ({ datenbank }, sql) => mitVerbindung(datenbank, async (verbindung) => (await verbindung.query(sql)).rows[0]);

async function frischerAufbau(t, abbild) {
  const aufbau = await starteAufbau({ verzeichnis: ROOT, ohneCpuGrenze: true, abbild });
  t.after(() => baueAb(aufbau));
  return aufbau;
}

async function mitElevenlabsUnter(t, url, arbeit) {
  const umgeleitet = `"run "*" node:"*) for wort in "$@"; do shift; case "$wort" in ELEVENLABS_API_BASE=*) wort='ELEVENLABS_API_BASE=${url}' ;; esac; set -- "$@" "$wort"; done ;;`;
  const vorher = process.env.PATH;
  process.env.PATH = echtesDockerMitEingriff(t, () => umgeleitet).pfad;
  try {
    return await arbeit();
  } finally {
    process.env.PATH = vorher;
  }
}

test("Bestand im Nachbau: S1 wird mit 1.000 Kunden und 50.000 Anrufen zum Abbild, auf dem ein frischer Aufbau ohne Nacharbeit weiterläuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const lauf = await baueBestand(t, { auftrag: { echterKunde: KUNDE_ECHT, danach: [KOSTENLAUF_NIMMT_DEN_ANRUF_SOFORT, ...MAILS_DIE_NIE_HINAUSGEHEN] } });
  const { kunde } = lauf.beobachtung;
  assert.equal(lauf.status, 0, `ein vollständiger Bestand endet mit 0:\n${lauf.ausgabe}`);
  const abbild = join(lauf.ziel, "bestand.dump");
  const beschreibung = JSON.parse(readFileSync(join(lauf.ziel, "beschreibung.json"), "utf8"));

  await t.test("die Last legt alle Kunden der Stufe an, nur mit ausgehenden Anrufen, kurzen Gesprächen und ohne Wartezeiten der Anbieter", () => {
    const { stufe, kundenAb, kunden, eingehendProzent } = lauf.beobachtung.bestand;
    assert.deepEqual({ stufe, kundenAb, kunden, eingehendProzent }, { stufe: "S1", kundenAb: 0, kunden: 1000, eingehendProzent: 0 });
    assert.deepEqual(lauf.beobachtung.ersatzWerte, { gespraechMs: KURZES_GESPRAECH_MS, wartezeiten: "aus" });
  });

  await t.test("Hermes verschickt Kundenmails, solange der Bestand entsteht, und zwar an den Ersatz-Server", () => {
    assert.deepEqual(lauf.beobachtung.mailversand, { eingerichtet: true, anErsatz: true });
  });

  await t.test("die Beschreibung nennt Stufe, Zahlen, Commit, Zeitpunkt und Größe", () => {
    const { migration, zeitpunkt, ...rest } = beschreibung;
    const commit = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.deepEqual(rest, { stufe: "S1", kunden: 1000, anrufe: 50_000, commit, groesseBytes: statSync(abbild).size });
    assert.equal(new Date(zeitpunkt).toISOString(), zeitpunkt, "der Zeitpunkt steht als ISO 8601 da");
    assert.ok(migration, "die Beschreibung nennt die neueste Migration");
  });

  await t.test("ein frischer Aufbau hat genau den beschriebenen Bestand ohne offene Arbeit, und ein Kunde daraus behält seine Nummer und telefoniert", async (t2) => {
    const aufbau = await frischerAufbau(t2, abbild);
    const { kunden, anrufe, migration } = beschreibung;
    assert.deepEqual(await abfrage(aufbau, INHALT_SQL), { kunden, anrufe, migration, unfertig: 0, ohne_beleg: 0, fristen: 0, auflegen: 0, offene_mails: 0 });
    assert.deepEqual((await abfrage(aufbau, MAILS_SQL)).versendet, ["vertrag", "willkommen"], "die Willkommens- und die Vertragsmail des Kunden sind verschickt");
    const wieder = await kundinRuftAn(aufbau, KUNDE_ECHT);
    assert.deepEqual({ hatteNummer: wieder.hatteNummer, nummer: wieder.nummer }, { hatteNummer: true, nummer: kunde.nummer }, "der Kunde aus dem Abbild behält seine Nummer");
    assert.notEqual(wieder.callId, kunde.callId, "sein Anruf auf dem Abbild ist ein neuer und kam bis zum Ergebnis");
  });

  await t.test("ohne Last fragt Hermes auf dem gerade abgelegten Abbild ElevenLabs nach keinem Gespräch daraus", async (t2) => {
    const elevenlabs = await starteEmpfaenger(t2, (_meldung, antwort) => antworteMit(antwort, HTTP_NICHT_GEFUNDEN));
    const aufbau = await mitElevenlabsUnter(t2, elevenlabs.url, () => frischerAufbau(t2, abbild));
    await mitVerbindung(aufbau.datenbank, (verbindung) => verbindung.query(PROBE_SQL));
    const gefragt = () => elevenlabs.meldungen().flatMap(({ pfad }) => (pfad.startsWith(GESPRAECHE) ? [pfad.slice(GESPRAECHE.length)] : []));
    await warteBis(t2, { quellen: [elevenlabs.quelle] }, () => gefragt().includes(PROBE_GESPRAECH));
    assert.deepEqual([...new Set(gefragt())], [PROBE_GESPRAECH], "gefragt wird nur nach dem Anruf, der nach dem Einspielen dazukam");
  });
});

for (const stufe of ["S2", "S3", "loeschen"]) {
  test(`Bestand im Nachbau: ${stufe} lehnt das Programm mit einem klaren Satz ab, bevor ein Container startet`, async (t) => {
    const { pfad, aufrufe } = dockerMitschrift();
    const ziel = join(neuerTempOrdner(), "ziel");
    const lauf = await nachbauBisZumEnde(t, ["--stufe", stufe, "--ziel", ziel], { pfad, programm: PROGRAMM });
    assert.notEqual(lauf.status, 0);
    assert.doesNotMatch(lauf.ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
    assert.match(lauf.ausgabe, new RegExp(`\\b${stufe}\\b`), "die Meldung nennt die abgelehnte Stufe");
    assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
    pruefeOhneAbbild({ ziel });
  });
}
