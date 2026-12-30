import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ROOT } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { baueBestand, mailSql, pruefeEndeVorDemErstenContainer, vorZeit } from "./bestand-nachbau-hilfe.js";
import { antworteMit, starteEmpfaenger } from "./ersatz-starten.js";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { kundinRuftAn } from "./nachbau-kundin.js";

const ZEITGRENZE_MS = 600_000;
const HTTP_NICHT_GEFUNDEN = 404;
const KURZES_GESPRAECH_MS = 2000;
const KUNDE_ECHT = "k6-bestand-0@last.invalid";
const GESPRAECHE = "/v1/convai/conversations/";
const PROBE_GESPRAECH = "conv_probe_nach_dem_abbild";

const INHALT_SQL = `SELECT (SELECT count(*)::int FROM account WHERE email ~ '^k6-bestand-[0-9]+@last\\.invalid$') AS kunden,
  (SELECT count(*)::int FROM call) AS anrufe,
  (SELECT max(name) FROM schema_migrations) AS migration,
  (SELECT count(*)::int FROM call WHERE status = 'active' OR auswertung = 'offen') AS unfertig,
  (SELECT count(*)::int FROM anruf_kosten WHERE elevenlabs_loeschen_offen) AS offene_loeschungen,
  (SELECT count(*)::int FROM anruf_frist) AS fristen,
  (SELECT count(*)::int FROM leitung_auflegen) AS auflegen,
  (SELECT count(*)::int FROM kundenmail WHERE freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL) AS offene_mails`;
const GROESSE_SQL = "SELECT pg_database_size(current_database())::float8 AS bytes";
const MAILS_SQL = `SELECT array_agg(anlass ORDER BY anlass) AS versendet FROM kundenmail
  WHERE versendet_at IS NOT NULL AND anbieter_kennung IS NOT NULL AND empfaenger = '${KUNDE_ECHT}'`;
const MAILS_DIE_NIE_HINAUSGEHEN = [mailSql({ kunde: 1, spalten: "freigegeben_at, entfallen_at", werte: "now(), now()" }), mailSql({ kunde: 2 })];
const PROBE_SQL = `WITH probe AS (
  INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at, elevenlabs_conversation_id)
  SELECT 'probe', tenant_id, 'probe', 'outbound', 'completed', ${vorZeit("now()", "121 seconds")}, ${vorZeit("now()", "121 seconds")}, ${vorZeit("now()", "121 seconds")}, '${PROBE_GESPRAECH}'
  FROM account WHERE email = '${KUNDE_ECHT}' RETURNING id, tenant_id)
  INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen) SELECT id, tenant_id, 1, true FROM probe`;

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
  const lauf = await baueBestand(t, { auftrag: { echterKunde: KUNDE_ECHT, danach: MAILS_DIE_NIE_HINAUSGEHEN } });
  const { kunde } = lauf.beobachtung;
  assert.equal(lauf.status, 0, `ein vollständiger Bestand endet mit 0:\n${lauf.ausgabe}`);
  const abbild = join(lauf.ziel, "bestand.dump");
  const beschreibung = JSON.parse(readFileSync(join(lauf.ziel, "beschreibung.json"), "utf8"));

  await t.test("die Last legt alle Kunden der Stufe an, mit kurzen Gesprächen und ohne Wartezeiten der Anbieter", () => {
    const { stufe, kundenAb, kunden } = lauf.beobachtung.bestand;
    assert.deepEqual({ stufe, kundenAb, kunden }, { stufe: "S1", kundenAb: 0, kunden: 1000 });
    assert.deepEqual(lauf.beobachtung.ersatzWerte, { gespraechMs: KURZES_GESPRAECH_MS, wartezeiten: "aus" });
  });

  await t.test("Hermes verschickt Kundenmails, solange der Bestand entsteht, und zwar an den Ersatz-Server", () => {
    assert.deepEqual(lauf.beobachtung.mailversand, { eingerichtet: true, anErsatz: true });
  });

  await t.test("die Beschreibung nennt Stufe, Zahlen, Commit, Zeitpunkt und die Größe von Abbild und Datenbank", () => {
    const { migration, zeitpunkt, datenbankBytes, ...rest } = beschreibung;
    const commit = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    assert.deepEqual(rest, { stufe: "S1", kunden: 1000, anrufe: 50_000, commit, groesseBytes: statSync(abbild).size });
    assert.equal(new Date(zeitpunkt).toISOString(), zeitpunkt, "der Zeitpunkt steht als ISO 8601 da");
    assert.ok(migration, "die Beschreibung nennt die neueste Migration");
    assert.ok(Number.isSafeInteger(datenbankBytes), `datenbankBytes nennt die Größe der Datenbank als ganze Zahl, da steht: ${JSON.stringify(datenbankBytes)}`);
    assert.ok(datenbankBytes > rest.groesseBytes, `die Datenbank (${datenbankBytes} Bytes) ist größer als ihr komprimiertes Abbild (${rest.groesseBytes} Bytes)`);
  });

  await t.test("ein frischer Aufbau hat genau den beschriebenen Bestand ohne offene Arbeit, und ein Kunde daraus behält seine Nummer und telefoniert", async (t2) => {
    const aufbau = await frischerAufbau(t2, abbild);
    const { kunden, anrufe, migration } = beschreibung;
    assert.deepEqual(await abfrage(aufbau, INHALT_SQL), { kunden, anrufe, migration, unfertig: 0, offene_loeschungen: 0, fristen: 0, auflegen: 0, offene_mails: 0 });
    const { bytes } = await abfrage(aufbau, GROESSE_SQL);
    assert.ok(beschreibung.datenbankBytes >= bytes, `die beschriebene Größe reicht für den eingespielten Bestand: er belegt ${bytes} Bytes, die Beschreibung nennt ${beschreibung.datenbankBytes}`);
    assert.deepEqual((await abfrage(aufbau, MAILS_SQL)).versendet, ["vertrag", "willkommen"], "die Willkommens- und die Vertragsmail des Kunden sind verschickt");
    const wieder = await kundinRuftAn(aufbau, KUNDE_ECHT);
    assert.deepEqual({ hatteNummer: wieder.hatteNummer, nummer: wieder.nummer }, { hatteNummer: true, nummer: kunde.nummer }, "der Kunde aus dem Abbild behält seine Nummer");
    assert.notEqual(wieder.callId, kunde.callId, "sein Anruf auf dem Abbild ist ein neuer und kam bis zum Ergebnis");
  });

  await t.test("ohne Last schickt Hermes auf dem gerade abgelegten Abbild zu keinem Gespräch daraus eine Anfrage an ElevenLabs", async (t2) => {
    const elevenlabs = await starteEmpfaenger(t2, (_meldung, antwort) => antworteMit(antwort, HTTP_NICHT_GEFUNDEN));
    const aufbau = await mitElevenlabsUnter(t2, elevenlabs.url, () => frischerAufbau(t2, abbild));
    await mitVerbindung(aufbau.datenbank, (verbindung) => verbindung.query(PROBE_SQL));
    const gefragt = () => elevenlabs.meldungen().flatMap(({ pfad }) => (pfad.startsWith(GESPRAECHE) ? [pfad.slice(GESPRAECHE.length)] : []));
    await warteBis(t2, { quellen: [elevenlabs.quelle] }, () => gefragt().includes(PROBE_GESPRAECH));
    assert.deepEqual([...new Set(gefragt())], [PROBE_GESPRAECH], "nur zum Löschen des Gesprächs, das nach dem Einspielen dazukam, geht etwas an ElevenLabs");
  });
});

test("Bestand im Nachbau: loeschen lehnt das Programm mit einem klaren Satz ab, bevor ein Container startet", async (t) => {
  await pruefeEndeVorDemErstenContainer(t, { argumente: ["--stufe", "loeschen"], nennt: /\bloeschen\b/ });
});
