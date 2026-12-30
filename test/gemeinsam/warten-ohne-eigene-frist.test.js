import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { warteAufMail } from "../abrechnung/widerruf-hilfen.js";
import { kindAnbinden } from "../abrechnung/nachbuchlauf-hilfen.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { sperreDatenbank } from "../anrufe/hermes-mit-postgres.js";
import { initInhaltAufTestdatenbank } from "../anrufe/init-inhalt-testdatenbank.js";
import { warteBis } from "../pg-helpers.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { frageKind } from "./kind-fragen.js";
import { mitKurzerFrist } from "./kurze-antwortfrist.mjs";
import { ohneZuWarten } from "./speicher-mit-haltestellen.js";
import { angerufenerHebtAb, initInhaltFuer } from "./vorspann-fahrzeug.js";

const ZEITGRENZE = { timeout: 60_000 };
const RUNDEN_FUER_EINEN_ABBRUCH = 20;
const EXIT_DES_KINDES = 3;
const HTTP_OK = 200;
const CALL_ID = "call_spaet";
const K6_ATTRAPPE = resolve(import.meta.dirname, "../helpers/k6-attrappe-signaturablage.mjs");

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

async function erstNachAllenEigenenFristen(warte, liefere) {
  let ergebnis;
  await mitKurzerFrist(async () => {
    ergebnis = warte().then((wert) => ({ wert }), (fehler) => ({ fehler }));
    for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
    await Promise.race([liefere(), ergebnis]);
    const { fehler } = await ergebnis;
    assert.equal(fehler?.message, undefined, "Was spät kommt, ist kein Fehler");
  });
  return (await ergebnis).wert;
}

const KIND = `
const gehalten = [];
process.on("message", ({ id, art }) => {
  if (art === "stirb") process.exit(${EXIT_DES_KINDES});
  if (art === "frage") return gehalten.push(id);
  for (const offen of gehalten) process.send({ id: offen, ergebnis: "späte Antwort" });
});
`;

function starteKind(t) {
  const kind = spawn(process.execPath, ["-e", KIND], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const beendet = once(kind, "exit");
  t.after(async () => {
    kind.kill("SIGTERM");
    await beendet;
  });
  return kind;
}

const AUFTRAGSWEGE = {
  "Auftrag an Hermes auf der Testdatenbank": frageKind,
  "Auftrag an Hermes im Nachbuchlauf": (kind, auftrag) => kindAnbinden(kind).auftrag(auftrag),
};

for (const [name, beauftrage] of Object.entries(AUFTRAGSWEGE)) {
  test(`${name}: antwortet der Prozess spät, bekommt der Test die Antwort`, ZEITGRENZE, async (t) => {
    const kind = starteKind(t);
    const antwort = await erstNachAllenEigenenFristen(
      () => beauftrage(kind, { art: "frage" }),
      () => kind.send({ art: "freigeben" }),
    );
    assert.equal(antwort, "späte Antwort");
  });

  test(`${name}: endet der Prozess ohne Antwort, ist der Test sofort rot und nennt Exit-Code und Auftrag`, ZEITGRENZE, async (t) => {
    const kind = starteKind(t);
    await assert.rejects(beauftrage(kind, { art: "stirb" }), ({ message }) => {
      assert.match(message, new RegExp(`beendet \\(code ${EXIT_DES_KINDES}\\)`));
      assert.match(message, /stirb/);
      return true;
    });
  });
}

test("Widerruf: kommt die Mail spät, wartet der Test auf sie", ZEITGRENZE, async (t) => {
  const mail = { ereignisse: new EventEmitter(), da: false };
  const srv = { warteBis: (kontext, bedingung, quellen) => warteBis(kontext, { quellen }, bedingung) };
  await erstNachAllenEigenenFristen(
    () => warteAufMail({ srv, mail }, t, { bedingung: () => mail.da, fehlt: "keine Mail" }),
    () => {
      mail.da = true;
      mail.ereignisse.emit("aenderung", "mail");
    },
  );
});

async function hermesMitSpaeterAnnahme(t) {
  const ereignisse = new EventEmitter();
  const pfade = [];
  const attrappe = await starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    pfade.push(anfrage.url.split("?")[0]);
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
  });
  t.after(() => attrappe.close());
  const gelesen = Promise.withResolvers();
  const zeile = { status: "active", answered_at: null, stream_token: "bindung", from_e164: "+4930555000700" };
  const lies = (wert) => {
    gelesen.resolve();
    return wert;
  };
  return {
    pfade,
    async hebeAb() {
      await gelesen.promise;
      for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
      zeile.answered_at = "2026-12-25T10:00:00.000Z";
      ereignisse.emit("aenderung", "call");
    },
    srv: {
      localUrl: attrappe.url,
      sql: async () => lies({ rows: [{ ...zeile }] }),
      leseSpeicher: async () =>
        lies({ calls: [{ id: CALL_ID, status: zeile.status, answeredAt: zeile.answered_at, streamToken: zeile.stream_token, from: zeile.from_e164 }] }),
      warteBis: (kontext, bedingung) => warteBis(kontext, { quellen: [ereignisse] }, bedingung),
    },
  };
}

const ANNAHMEWEGE = {
  angerufenerHebtAb: { starte: (srv) => angerufenerHebtAb(srv, CALL_ID), pfade: ["/voice/vorspann"] },
  initInhaltFuer: { starte: (srv) => initInhaltFuer(srv, { callId: CALL_ID }), pfade: ["/voice/vorspann", "/webhooks/elevenlabs/init"] },
  initInhaltAufTestdatenbank: { starte: (srv) => initInhaltAufTestdatenbank(srv, { callId: CALL_ID }), pfade: ["/voice/vorspann", "/webhooks/elevenlabs/init"] },
};

for (const [name, { starte, pfade }] of Object.entries(ANNAHMEWEGE)) {
  test(`${name}: steht die Annahme des Anrufs spät in der Datenbank, geht der Test normal weiter`, ZEITGRENZE, async (t) => {
    const hermes = await hermesMitSpaeterAnnahme(t);
    await erstNachAllenEigenenFristen(() => starte(hermes.srv), hermes.hebeAb);
    assert.deepEqual(hermes.pfade, pfade);
  });
}

test("Schreibvorgänge je Anruf: wird ein Vorgang spät fertig, bekommt der Test sein Ergebnis", ZEITGRENZE, async () => {
  const vorgang = Promise.withResolvers();
  const wert = await erstNachAllenEigenenFristen(
    () => ohneZuWarten(vorgang.promise, "Der Vorgang wartet auf einen fremden Anruf"),
    () => vorgang.resolve("gespeichert"),
  );
  assert.equal(wert, "gespeichert");
});

test("Datenbank sperren: endet eine Sitzung erst beim zweiten Versuch, ist die Datenbank danach trotzdem gesperrt", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const verwaltung = await db.verbinden();
  const versuche = [];
  const sql = async (text, werte) => {
    versuche.push(text);
    if (versuche.length === 1) return { rows: [{ pid: 1, beendet: false }] };
    return verwaltung.query(text, werte);
  };
  await sperreDatenbank(sql, db);
  assert.equal(versuche.length, 2);
});

const FRISTEN_SOFORT_ABGELAUFEN = `
AbortSignal.timeout = () => AbortSignal.abort(new Error("eigene Frist abgelaufen"));
`;

test("Lastlauf: antwortet Hermes spät, legt die k6-Attrappe trotzdem den Status jeder Anfrage ab", ZEITGRENZE, async (t) => {
  const ablage = mkdtempSync(join(tmpdir(), "k6-attrappe-spaet-"));
  t.after(() => rmSync(ablage, { recursive: true, force: true }));
  const attrappe = await starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    antwort.writeHead(HTTP_OK).end();
  });
  t.after(() => attrappe.close());
  const webhook = { kopf: {}, koerper: "" };
  const konfiguration = { ablage, ziele: [attrappe.url], sendeWebhooks: true, webhooks: { gueltig: [webhook], ungueltig: [webhook] }, ergebnisse: [{}] };
  const konfigurationsdatei = join(ablage, "eingabe.json");
  writeFileSync(konfigurationsdatei, JSON.stringify(konfiguration));
  const vorladen = `--import=data:text/javascript,${encodeURIComponent(FRISTEN_SOFORT_ABGELAUFEN)}`;
  const argumente = [vorladen, K6_ATTRAPPE, "-e", `LAST_KONFIG=${konfigurationsdatei}`, "-e", `LAST_ERGEBNIS=${join(ablage, "ergebnis.json")}`];
  const lauf = spawn(process.execPath, argumente, { stdio: ["ignore", "ignore", "pipe"] });
  let fehlerausgabe = "";
  lauf.stderr.on("data", (teil) => (fehlerausgabe += teil));
  const [code] = await once(lauf, "close");
  assert.equal(code, 0, fehlerausgabe);
  assert.deepEqual(JSON.parse(readFileSync(join(ablage, "status-0.json"), "utf8")), { gueltig: HTTP_OK, ungueltig: HTTP_OK });
});
