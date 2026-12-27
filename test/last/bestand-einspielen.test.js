import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { GROESSE_GRENZE_BYTES } from "../../scripts/last/bestand-stufen.mjs";
import { reiheNachts, VON_HAND } from "../helpers/lasttest-reihe.js";
import { KONTO_SQL, MANDANT_SQL, verbunden } from "./bestand-welt.js";
import {
  abbildVon,
  adresseMitTls,
  adresseVon,
  alteLastdatenbankSteht,
  entzieheAnlegen,
  erlaubeAnlegen,
  gibErweiterungNichtVor,
  gibErweiterungVor,
  NORMALE,
  ohnePostgresServer,
  pruefeAbbruch,
  pruefeGelungen,
  ROLLE,
  starteStaging,
  stelleAlteLastdatenbankHin,
  zaehle,
  zaehleBestandskunden,
  ZAHLEN,
} from "./lastdatenbank-welt.js";

const NENNT_DIE_STUFEN = /S1\W+S2\W+(?:(?:und|oder)\W+)?S3/;
const HALBES_ABBILD_BYTES = 20_000;
const KNAPP_UNTER_DER_GRENZE = GROESSE_GRENZE_BYTES - 1_000_000;

const mitStufe = (bestand) => VON_HAND("kurz", undefined, bestand);

test("Löschschutz: Verlangt jemand den Neuaufbau einer anderen Datenbank als hermes_last, wird er abgelehnt, und keine Anweisung geht an die Datenbank", async () => {
  const { legeLastdatenbankNeuAn } = await import("../../scripts/last/lastdatenbank.mjs");
  const anweisungen = [];
  const abfrage = async (sql) => {
    anweisungen.push(sql);
    return { rows: [] };
  };
  for (const name of ["hermes", NORMALE, "postgres", "HERMES_LAST", "hermes_last2", "hermes_last ", ' hermes_last"; DROP DATABASE hermes; --', "", undefined, null, ["hermes_last"]]) {
    await assert.rejects(async () => legeLastdatenbankNeuAn({ name, abfrage }), /hermes_last/, `Name ${JSON.stringify(name)}`);
    assert.deepEqual(anweisungen, [], `Name ${JSON.stringify(name)}`);
  }
  await legeLastdatenbankNeuAn({ name: "hermes_last", abfrage });
  assert.match(anweisungen.join("\n"), /DROP DATABASE[\s\S]*hermes_last[\s\S]*CREATE DATABASE[\s\S]*hermes_last/i, "die Lastdatenbank selbst wird gelöscht und neu angelegt");
});

const ohneServer = ohnePostgresServer();
const aufStaging = (name, arbeit) => test(name, { skip: ohneServer }, arbeit);

let staging;
before(async () => {
  if (!ohneServer) staging = await starteStaging();
});
after(() => staging?.stoppe());

aufStaging("Danach hat hermes_last genau die Kunden und Anrufe, die das Abbild nennt, und die normale Datenbank von Staging ist unverändert", async () => {
  const vorher = await zaehle(staging, NORMALE);
  assert.ok(vorher.kunden > 0 && vorher.anrufe > 0, "in der normalen Datenbank liegen Testkonten");
  await pruefeGelungen(staging);
  assert.deepEqual(await zaehleBestandskunden(staging), ZAHLEN.S1);
  assert.deepEqual(await zaehle(staging, NORMALE), vorher);
});

aufStaging("Die nächste Reihe beginnt wieder mit dem Bestand des Abbilds: Kunden der vorigen Reihe sind weg, auch wenn noch jemand mit hermes_last verbunden ist", async (t) => {
  await pruefeGelungen(staging);
  const haengt = await verbunden(adresseMitTls(staging, "hermes_last"));
  haengt.on("error", () => undefined);
  t.after(() => haengt.end().catch(() => undefined));
  await haengt.query("SELECT set_config('app.current_tenant', $1, false)", ["aus-der-vorigen-reihe"]);
  await haengt.query(MANDANT_SQL, ["aus-der-vorigen-reihe"]);
  await haengt.query(KONTO_SQL, ["aus-der-vorigen-reihe", "k6-bestand-99@last.invalid", "aus-der-vorigen-reihe"]);
  assert.equal((await zaehleBestandskunden(staging)).kunden, ZAHLEN.S1.kunden + 1, "die vorige Reihe hat einen Kunden hinterlassen");
  await pruefeGelungen(staging);
  assert.deepEqual(await zaehleBestandskunden(staging), ZAHLEN.S1);
});

aufStaging("Die gewählte Stufe wird eingespielt, nachts ohne Angabe S1", async () => {
  const abbilder = [abbildVon(staging, "S1"), abbildVon(staging, "S2")];
  await pruefeGelungen(staging, { start: mitStufe("S2"), abbilder });
  assert.deepEqual(await zaehleBestandskunden(staging), ZAHLEN.S2);
  await pruefeGelungen(staging, { start: (await reiheNachts()).lage, abbilder });
  assert.deepEqual(await zaehleBestandskunden(staging), ZAHLEN.S1);
});

aufStaging("Zählt hermes_last nach dem Einspielen etwas anderes als das Abbild nennt, endet der Schritt rot mit Ist und Soll", async () => {
  const { grund } = await pruefeAbbruch(staging, { abbilder: [abbildVon(staging, "S1", { kunden: 1000, anrufe: 777 })] });
  for (const zahl of [ZAHLEN.S1.kunden, ZAHLEN.S1.anrufe, 1000, 777]) assert.match(grund, new RegExp(`(?<!\\d)${zahl}(?!\\d)`), `${zahl} fehlt: ${grund}`);
});

for (const [lage, datenbank] of [
  ["nennt selbst hermes_last", "hermes_last"],
  ["nennt hermes_last in kodierter Form", "hermes%5Flast"],
  ["nennt keine Datenbank", undefined],
  ["nennt nach dem Schrägstrich keine Datenbank", ""],
]) {
  aufStaging(`Die Adresse der normalen Datenbank ${lage}: Der Schritt endet mit Grund, und keine Anweisung geht an den Server`, async () => {
    await stelleAlteLastdatenbankHin(staging);
    const { grund, anweisungen } = await pruefeAbbruch(staging, { adresse: datenbank === undefined ? adresseVon(staging).replace(`/${NORMALE}`, "") : adresseVon(staging, datenbank) });
    assert.match(grund, /STAGING_DATENBANK_URL/, "der Grund nennt den Zugang, der zu prüfen ist");
    assert.deepEqual(anweisungen, []);
    assert.equal(await alteLastdatenbankSteht(staging), true);
  });
}

for (const [lage, abbilder, erwartet] of [
  ["Es gibt kein Abbild der Stufe", () => [abbildVon(staging, "S2")], /(?=.*kein Abbild)(?=.*„Bestand“)(?=.*S1)/],
  ["Das Abbild nennt die Größe seiner Datenbank nicht", () => [abbildVon(staging, "S1", { ohne: ["datenbankBytes"] })], /(?=.*„Bestand“)(?=.*S1)/],
  ["Der Bestand passt neben der normalen Datenbank nicht mehr in den Speicher", () => [abbildVon(staging, "S1", { datenbankBytes: KNAPP_UNTER_DER_GRENZE })], /Speicher|Grenze|groß|Größe/],
]) {
  aufStaging(`${lage}: Der Schritt endet mit Grund, und die vorhandene hermes_last bleibt, wie sie war`, async () => {
    await stelleAlteLastdatenbankHin(staging);
    const { grund } = await pruefeAbbruch(staging, { abbilder: abbilder() });
    assert.match(grund, erwartet);
    assert.doesNotMatch(grund, /\bort\b/i, "der Ablauf „Bestand“ kennt keine Wahl des Ortes");
    assert.equal(await alteLastdatenbankSteht(staging), true);
  });
}

for (const bestand of ["ohne", "S1:S2", "S1:S3", "S2:S3"]) {
  aufStaging(`Eine Reihe mit bestand „${bestand}“ endet vor jeder Änderung mit einem Satz, der S1, S2 und S3 nennt`, async () => {
    await stelleAlteLastdatenbankHin(staging);
    const { grund, anweisungen } = await pruefeAbbruch(staging, { start: mitStufe(bestand) });
    assert.match(grund, NENNT_DIE_STUFEN);
    assert.deepEqual(anweisungen, []);
    assert.equal(await alteLastdatenbankSteht(staging), true);
  });
}

aufStaging("Ein abgeschnittenes Abbild endet rot mit Grund und ohne Zugangsdaten", async () => {
  await pruefeAbbruch(staging, { abbilder: [abbildVon(staging, "S1", { abgeschnittenAuf: HALBES_ABBILD_BYTES })] });
});

for (const [lage, adresse] of [
  ["Das Kennwort für die normale Datenbank ist falsch", () => adresseVon(staging, NORMALE, { kennwort: "fal/sches+kennwort" })],
  ["Die normale Datenbank gibt es nicht", () => adresseVon(staging, "gibt_es_nicht")],
]) {
  aufStaging(`${lage}: Der Schritt endet rot mit Grund und ohne Zugangsdaten`, async () => {
    await pruefeAbbruch(staging, { adresse: adresse() });
  });
}

aufStaging("Kommt pg_restore nicht in die Datenbank, endet der Schritt rot mit Grund, ohne Rechner und Nutzer aus der Meldung von Postgres", async () => {
  await pruefeAbbruch(staging, { pgRestore: `PGPASSWORD=falsch exec '${join(staging.bin, "pg_restore")}' "$@"` });
});

aufStaging("Lehnt Postgres beim Einspielen eine Anweisung ab, steht sein Fehler im Grund, aber weder Zugangsdaten noch Kundendaten noch der Befehl", async () => {
  const [nutzer, kennwort] = [ROLLE, new URL(adresseVon(staging)).password];
  const zeilen = [
    "pg_restore: while PROCESSING TOC:",
    "pg_restore: from TOC entry 4711; 0 16999 TABLE DATA account quelle",
    `pg_restore: error: could not execute query: ERROR:  permission denied for role ${nutzer} on localhost with ${kennwort}`,
    "DETAIL:  Key (email)=(kunde@example.invalid) already exists.",
    "CONTEXT:  COPY account, line 1: kunde@example.invalid",
    "Command was: ALTER TABLE public.account ADD CONSTRAINT nur_im_befehl CHECK (true);",
  ];
  const { grund, veroeffentlicht } = await pruefeAbbruch(staging, { pgRestore: `cat >&2 <<'ENDE'\n${zeilen.join("\n")}\nENDE\nexit 1` });
  assert.match(grund, /permission denied for role/);
  for (const text of ["kunde@example.invalid", "nur_im_befehl"]) assert.ok(!veroeffentlicht.includes(text), `„${text}“ ist zu lesen: ${veroeffentlicht}`);
});

aufStaging("Lässt sich die Abfragestatistik in hermes_last nicht einrichten, endet der Schritt rot mit diesem Grund, statt dass später die Messung fehlt", async (t) => {
  await gibErweiterungNichtVor(staging);
  t.after(() => gibErweiterungVor(staging));
  const { grund } = await pruefeAbbruch(staging);
  assert.match(grund, /abfragen_erweiterung_fehlt/);
});

aufStaging("Darf der Nutzer der Adresse keine Datenbank anlegen, nennt der Grund das fehlende Recht CREATEDB", async (t) => {
  await entzieheAnlegen(staging);
  t.after(() => erlaubeAnlegen(staging));
  const { grund } = await pruefeAbbruch(staging);
  assert.match(grund, /CREATEDB/);
});
