import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { seedCall, seedState } from "../helpers.js";
import { aenderungAnEltern, meldeNachSchreiben } from "../helpers/speicher-aenderung-melden.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MELDER = fileURLToPath(new URL("../helpers/speicher-aenderung-melden.js", import.meta.url));

function testkontext() {
  const abbruch = new AbortController();
  return { t: { signal: abbruch.signal }, abbrechen: () => abbruch.abort() };
}

function zaehlendeBedingung(ergebnisJeLauf) {
  const gelaufen = new EventEmitter();
  const bedingung = () => {
    bedingung.laeufe += 1;
    gelaufen.emit("lauf");
    return ergebnisJeLauf(bedingung.laeufe);
  };
  bedingung.laeufe = 0;
  bedingung.naechsterLauf = () => once(gelaufen, "lauf");
  return bedingung;
}

test("warteBis: Bedingung beim Aufruf schon erfuellt -> Wert sofort, keine zweite Pruefung", { timeout: ZEITGRENZE_MS }, async () => {
  const { t } = testkontext();
  const quelle = new EventEmitter();
  const bedingung = zaehlendeBedingung(() => ({ billedAt: "jetzt" }));
  assert.deepEqual(await warteBis(t, { quellen: [quelle] }, bedingung), { billedAt: "jetzt" });
  quelle.emit("aenderung");
  assert.equal(bedingung.laeufe, 1, "die erfuellte Bedingung wird nicht noch einmal geprueft");
  assert.equal(quelle.listenerCount("aenderung"), 0, "nach dem Ende hoert warteBis nicht mehr zu");
});

test("warteBis: drei Ereignisse, erst beim dritten erfuellt -> Wert des dritten Laufs, Bedingung lief viermal", { timeout: ZEITGRENZE_MS }, async () => {
  const { t } = testkontext();
  const quelle = new EventEmitter();
  const bedingung = zaehlendeBedingung((lauf) => (lauf === 4 ? { lauf } : null));
  const ergebnis = warteBis(t, { quellen: [quelle] }, bedingung);
  assert.equal(quelle.listenerCount("aenderung"), 1, "gleich nach dem Aufruf hoert warteBis auf die uebergebene Quelle");
  for (let ereignis = 1; ereignis <= 3; ereignis += 1) {
    const naechster = bedingung.naechsterLauf();
    quelle.emit("aenderung");
    await naechster;
  }
  assert.deepEqual(await ergebnis, { lauf: 4 });
  assert.equal(bedingung.laeufe, 4);
});

test("warteBis: asynchrone Bedingung, Ereignisse waehrend einer laufenden Pruefung -> genau eine weitere Pruefung danach", { timeout: ZEITGRENZE_MS }, async () => {
  const { t, abbrechen } = testkontext();
  const quelle = new EventEmitter();
  const freigaben = [];
  let laeufe = 0;
  const begonnen = new EventEmitter();
  const bedingung = () => {
    laeufe += 1;
    begonnen.emit("lauf");
    return new Promise((erfuellen) => freigaben.push(erfuellen));
  };
  const ergebnis = warteBis(t, { quellen: [quelle] }, bedingung);
  quelle.emit("aenderung");
  quelle.emit("aenderung");
  quelle.emit("aenderung");
  const zweiterLauf = once(begonnen, "lauf");
  freigaben[0](false);
  await zweiterLauf;
  assert.equal(laeufe, 2, "drei Ereignisse waehrend der ersten Pruefung fuehren zu genau einer weiteren");
  freigaben[1]("zweiter Wert");
  assert.equal(await ergebnis, "zweiter Wert");
  assert.equal(laeufe, 2);
  abbrechen();
});

test("warteBis: kein Ereignis nach dem ersten Aufruf -> keine zweite Pruefung, beim Abbruch Fehler mit dem zuletzt gelesenen Wert", { timeout: ZEITGRENZE_MS }, async () => {
  const { t, abbrechen } = testkontext();
  const quelle = new EventEmitter();
  const ABRUFE_BISHER = 0;
  const bedingung = zaehlendeBedingung(() => ABRUFE_BISHER);
  const ersterLauf = bedingung.naechsterLauf();
  const ergebnis = warteBis(t, { quellen: [quelle] }, bedingung);
  await ersterLauf;
  abbrechen();
  await assert.rejects(ergebnis, (fehler) => fehler.message.endsWith(`zuletzt gelesen: ${JSON.stringify(ABRUFE_BISHER)}`));
  assert.equal(bedingung.laeufe, 1, "ohne Ereignis fragt warteBis nicht in einer Schleife nach");
});

test("warteBis: Aufruf ohne Testkontext -> sofortiger Fehler, die Bedingung wird nie aufgerufen", { timeout: ZEITGRENZE_MS }, async () => {
  const bedingung = zaehlendeBedingung(() => true);
  await assert.rejects(warteBis(undefined, { quellen: [new EventEmitter()] }, bedingung), /t\.signal/);
  await assert.rejects(warteBis({}, { quellen: [new EventEmitter()] }, bedingung), /t\.signal/);
  assert.equal(bedingung.laeufe, 0);
});

test("warteBis: Kindprozess stirbt mit Code 1 und Ausgabe 'Speicher kaputt' -> Fehler nennt code 1 und die Ausgabe", { timeout: ZEITGRENZE_MS }, async () => {
  const { t } = testkontext();
  const kind = spawn(process.execPath, ["-e", "process.stdin.once('data', () => { console.error('Speicher kaputt'); process.exit(1); })"], { stdio: ["pipe", "pipe", "pipe"] });
  const puffer = { text: "" };
  const quelle = new EventEmitter();
  for (const strom of [kind.stdout, kind.stderr]) strom.on("data", (teil) => (puffer.text += teil.toString()));
  const ergebnis = warteBis(t, { quellen: [quelle], kind, ausgabe: () => puffer.text }, () => false);
  kind.stdin.end("los");
  await assert.rejects(ergebnis, (fehler) => fehler.message.includes("code 1") && fehler.message.includes("Speicher kaputt"), "der Fehler nennt den Austrittscode und die letzten Zeilen aus der Funktion ausgabe");
});

test("Meldung im Kind: das Ergebnis einer schreibenden Anfrage kommt unveraendert, danach genau eine Meldung", { timeout: ZEITGRENZE_MS }, async () => {
  const zeilen = { rows: [{ id: "call_1" }] };
  let meldungen = 0;
  const abfrage = meldeNachSchreiben(async () => zeilen, () => (meldungen += 1));
  assert.equal(await abfrage("UPDATE call SET billed_at = $1 WHERE id = $2", ["jetzt", "call_1"]), zeilen);
  assert.equal(meldungen, 1);
  assert.equal(await abfrage("SELECT * FROM call WHERE id = $1 FOR UPDATE", ["call_1"]), zeilen);
  assert.equal(meldungen, 1, "eine lesende Anfrage meldet nichts");
});

test("Meldung im Kind: ein COMMIT meldet nur, wenn die Transaktion geschrieben hat", { timeout: ZEITGRENZE_MS }, async () => {
  let meldungen = 0;
  const abfrage = meldeNachSchreiben(async () => ({ rows: [] }), () => (meldungen += 1));
  for (const text of ["BEGIN", "SELECT set_config('app.current_tenant', $1, true)", "SELECT * FROM call WHERE id = $1", "COMMIT"]) await abfrage(text, []);
  assert.equal(meldungen, 0, "eine lesende Transaktion meldet keine Änderung, sonst liest warteBis endlos");
  for (const text of ["BEGIN", "UPDATE call SET summary = $1 WHERE id = $2", "COMMIT"]) await abfrage(text, []);
  assert.equal(meldungen, 2, "die Schreibung meldet, das COMMIT danach noch einmal, weil die Änderung erst dann sichtbar ist");
  for (const text of ["BEGIN", "INSERT INTO call (id) VALUES ($1)", "ROLLBACK", "BEGIN", "COMMIT"]) await abfrage(text, []);
  assert.equal(meldungen, 3, "nach ROLLBACK zählt die verworfene Schreibung nicht für das nächste COMMIT");
});

test("Meldung im Kind: eine Anfrage von Hermes schlaegt fehl -> derselbe Fehler, keine Meldung", { timeout: ZEITGRENZE_MS }, async () => {
  const kaputt = new Error("duplicate key value violates unique constraint");
  let meldungen = 0;
  const abfrage = meldeNachSchreiben(async () => {
    throw kaputt;
  }, () => (meldungen += 1));
  await assert.rejects(abfrage("INSERT INTO call (id) VALUES ($1)", ["call_1"]), (fehler) => fehler === kaputt);
  assert.equal(meldungen, 0);
});

test("Meldung im Kind: Melden wirft oder der IPC-Kanal ist zu -> Hermes bekommt das Ergebnis, kein error auf dem Prozess", { timeout: ZEITGRENZE_MS }, async () => {
  const zeilen = { rows: [] };
  const werfend = meldeNachSchreiben(async () => zeilen, () => {
    throw new Error("Channel closed");
  });
  assert.equal(await werfend("INSERT INTO call (id) VALUES ($1)", ["call_1"]), zeilen);

  const prozess = new EventEmitter();
  prozess.connected = true;
  prozess.gesendet = [];
  prozess.send = (meldung, rueckruf) => {
    prozess.gesendet.push(meldung);
    if (typeof rueckruf !== "function") return prozess.emit("error", Object.assign(new Error("Channel closed"), { code: "ERR_IPC_CHANNEL_CLOSED" }));
    rueckruf(Object.assign(new Error("Channel closed"), { code: "ERR_IPC_CHANNEL_CLOSED" }));
    return false;
  };
  const melden = aenderungAnEltern(prozess);
  melden();
  assert.equal(prozess.gesendet.length, 1);
  prozess.connected = false;
  melden();
  assert.equal(prozess.gesendet.length, 1, "bei geschlossenem Kanal wird nichts gesendet");
});

test("Meldung im Kind: ein echter Kindprozess mit getrenntem IPC-Kanal meldet nichts und stuerzt nicht ab", { timeout: ZEITGRENZE_MS }, async () => {
  const skript = `import { aenderungAnEltern, meldeNachSchreiben } from ${JSON.stringify(MELDER)};
    process.disconnect();
    const ergebnis = await meldeNachSchreiben(async () => "geschrieben", aenderungAnEltern(process))("INSERT INTO call (id) VALUES ($1)", ["x"]);
    console.log(ergebnis);`;
  const kind = spawn(process.execPath, ["--input-type=module", "-e", skript], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const meldungen = [];
  kind.on("message", (meldung) => meldungen.push(meldung));
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil.toString()));
  kind.stderr.on("data", (teil) => (ausgabe += teil.toString()));
  const [code] = await once(kind, "close");
  assert.equal(code, 0, ausgabe);
  assert.equal(ausgabe.trim(), "geschrieben");
  assert.deepEqual(meldungen, []);
});

test("Hermes auf pglite: ein Schreiben meldet aenderung mit 'speicher', eigene Anfragen erreichen den beobachteten Pool nicht, srv.warteBis liefert den Wert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ seed: seedState({ calls: [seedCall({ id: "call_laufend" })] }) });
  t.after(() => srv.stop());

  const marke = `marke-${randomUUID()}`;
  const kennung = await srv.anfragen.zaehlen(/SELECT/, marke);
  await srv.sql("SELECT $1::text", [marke]);
  await srv.sqlAlsHermes(BOOTSTRAP_TENANT_ID, "SELECT $1::text", [marke]);
  assert.equal(await srv.anfragen.gezaehlt(kennung), 0, "die eigenen Anfragen laufen ueber den unbeobachteten Pool");

  const quellen = [];
  srv.ereignisse.on("aenderung", (quelle) => quellen.push(quelle));
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/call_laufend/cancel`, {
    method: "POST",
    headers: { "x-internal-tenant": BOOTSTRAP_TENANT_ID },
  });
  assert.equal(antwort.status, HTTP_OK);
  const statusVon = (stand) => stand.calls.find((anruf) => anruf.id === "call_laufend")?.status;
  const status = await srv.warteBis(t, async () => statusVon(await srv.leseSpeicher()) === "cancelled" && "cancelled");
  assert.equal(status, "cancelled");
  await srv.warteBis(t, () => quellen.includes("speicher"));
  assert.ok(quellen.includes("speicher"), "ein Schreiben von Hermes meldet aenderung mit der Quelle speicher");
});
