import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { baueAb, messeLast, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { echtesDockerMitEingriff, mitBeobachter, nachbauBisZumEnde, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const EXIT_SIGTERM = 143;
const MIB = 1024 * 1024;
const HERMES_SPEICHER = 512 * MIB;
const POSTGRES_SPEICHER = 1024 * MIB;
const GROESSER_ALS_JEDER_PUFFER = 8 * MIB;
const FEHLENDES_ENDE = 200;
const FEHLERZEILE_VON_PG_RESTORE = /pg_restore: error: \S/;
const SIGNAL_WAEHREND_PG_RESTORE_HAENGT = '"exec "*pg_restore*) kill -TERM "$PPID"; exec sleep 3600 ;;';
const ANRUFE_SQL = "SELECT json_agg(id ORDER BY id) AS anrufe FROM call";
const KUNDEN_SQL = "SELECT json_agg(email ORDER BY email) AS kunden FROM account";

function schreibeDatei(inhalt) {
  const datei = join(neuerTempOrdner(), "bestand.dump");
  writeFileSync(datei, inhalt);
  return datei;
}

function legeAbbildAb({ container }) {
  const datei = schreibeDatei("");
  const ziel = openSync(datei, "w");
  const { status, stderr } = spawnSync("docker", ["exec", container.postgres, "pg_dump", "--username", "postgres", "--format", "custom", "hermes"], { stdio: ["ignore", ziel, "pipe"], encoding: "utf8" });
  closeSync(ziel);
  assert.equal(status, 0, `pg_dump schreibt das Abbild: ${stderr}`);
  return datei;
}

async function leseBestand({ datenbank }) {
  return mitVerbindung(datenbank, async (verbindung) => {
    const kunden = await verbindung.query(KUNDEN_SQL);
    const anrufe = await verbindung.query(ANRUFE_SQL);
    return { ...kunden.rows[0], ...anrufe.rows[0] };
  });
}

async function erzeugeQuelle(t) {
  const aufbau = await starteAufbau({ verzeichnis: ROOT });
  t.after(() => baueAb(aufbau));
  const { k6Befehl, beobachtung } = mitBeobachter("kundin");
  await messeLast(aufbau, { art: "vergleich", k6Befehl });
  const { kundin } = beobachtung({ status: 0, ausgabe: "" });
  const bestand = await leseBestand(aufbau);
  assert.ok(bestand.kunden.includes(kundin.email) && bestand.anrufe.includes(kundin.callId), "die Quelle enthält die Kundin und ihren Anruf");
  return { abbild: legeAbbildAb(aufbau), bestand, kundin };
}

async function pruefeGescheitertesAbbild(t, { abbild, grund }) {
  const docker = echtesDockerMitEingriff(t);
  const { argumente, ergebnisDatei } = mitBeobachter("scheitert", ["--abbild", abbild]);
  const lauf = await nachbauBisZumEnde(t, argumente, docker);
  assert.notEqual(lauf.status, 0, `ohne das Abbild gibt es keine Messung:\n${lauf.ausgabe}`);
  assert.match(lauf.ausgabe, /\bDatenbank-Abbild\b/, "die Meldung nennt das Datenbank-Abbild");
  assert.match(lauf.ausgabe, grund, "die Meldung zeigt den Grund");
  assert.ok(!docker.gestartet().some((name) => name.endsWith("-hermes")), "auf einem gescheiterten Abbild startet Hermes nicht");
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
  assert.deepEqual(lauf.uebrigeProzesse, [], "kein Prozess des Aufbaus läuft weiter");
  assert.ok(!existsSync(ergebnisDatei), "es entsteht keine Ergebnisdatei");
}

test("Nachbau mit Abbild: Kunden und Anrufe der Quelle sind vor der Last da, eine Kundin daraus telefoniert weiter, und ein Abbild ohne Ende wird abgelehnt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const quelle = await erzeugeQuelle(t);

  await t.test("die Last beginnt auf dem Inhalt des Abbilds, und anrufe zählt nur die neuen", async (t2) => {
    const docker = echtesDockerMitEingriff(t2);
    const { argumente, ergebnisDatei, beobachtung } = mitBeobachter("kundin", ["--abbild", quelle.abbild]);
    const lauf = await nachbauBisZumEnde(t2, argumente, docker);
    const { bestand, kundin } = beobachtung(lauf);
    assert.equal(lauf.status, 0, `der Nachbau endet mit 0:\n${lauf.ausgabe}`);
    const { aufbereitet, ...inhalt } = bestand;
    assert.deepEqual(inhalt, quelle.bestand, "vor der Last stehen genau die Kunden und Anrufe der Quelle in der Datenbank");
    assert.equal(aufbereitet, true, "vor der Last lief VACUUM ANALYZE, sonst misst der Nachbau Abfragen ohne Statistik");
    assert.deepEqual({ hatteNummer: kundin.hatteNummer, nummer: kundin.nummer }, { hatteNummer: true, nummer: quelle.kundin.nummer }, "die Kundin aus dem Abbild behält ihre Nummer");
    assert.ok(!quelle.bestand.anrufe.includes(kundin.callId), "ihr Anruf auf dem Abbild ist ein neuer und kam bis zum Ergebnis");
    assert.equal(JSON.parse(readFileSync(ergebnisDatei, "utf8")).anrufe, 1, "anrufe zählt den neuen Anruf, nicht die aus dem Abbild");
  });

  await t.test("ein abgeschnittenes Abbild beendet das Programm mit den Fehlerzeilen von pg_restore", async (t2) => {
    const abbild = schreibeDatei(readFileSync(quelle.abbild).subarray(0, -FEHLENDES_ENDE));
    await pruefeGescheitertesAbbild(t2, { abbild, grund: FEHLERZEILE_VON_PG_RESTORE });
  });
});

test("Nachbau mit Abbild: eine große Datei, die kein Abbild ist, beendet das Programm mit den Fehlerzeilen von pg_restore und ohne Container", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  await pruefeGescheitertesAbbild(t, { abbild: schreibeDatei(Buffer.alloc(GROESSER_ALS_JEDER_PUFFER, "kein Abbild\n")), grund: FEHLERZEILE_VON_PG_RESTORE });
});

test("Nachbau mit Abbild: fehlt die Datei, nennt die Meldung das Datenbank-Abbild und den Pfad", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const abbild = join(neuerTempOrdner(), "fehlt.dump");
  await pruefeGescheitertesAbbild(t, { abbild, grund: /fehlt\.dump/ });
});

test("Nachbau mit Abbild: SIGTERM während des Einspielens bricht es ab, entfernt die Container und endet mit 143", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t, () => SIGNAL_WAEHREND_PG_RESTORE_HAENGT);
  const lauf = await nachbauBisZumEnde(t, mitBeobachter("scheitert", ["--abbild", schreibeDatei("Inhalt egal")]).argumente, docker);
  assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
  assert.equal(docker.gestartet().length, 1, `nur Postgres wurde gestartet:\n${lauf.ausgabe}`);
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
});

test("Nachbau: mit --ohne-cpu-grenze haben Hermes und Postgres keine CPU-Grenze, die Speichergrenzen bleiben", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { argumente, beobachtung } = mitBeobachter("scheitert", ["--ohne-cpu-grenze"]);
  const { container } = beobachtung(await nachbauBisZumEnde(t, argumente, echtesDockerMitEingriff(t)));
  const ohneCpu = (speicher) => ({ nanoCpus: 0, speicher, speicherMitAuslagerung: speicher });
  assert.deepEqual(container.hermes.grenzen, ohneCpu(HERMES_SPEICHER), "Hermes");
  assert.deepEqual(container.postgres.grenzen, ohneCpu(POSTGRES_SPEICHER), "Postgres");
});
