import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "../helpers.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const ANRUFREGELN = path.join("docs", "betrieb", "grafana", "anrufregeln.json");
const ALARMREGELN = path.join("docs", "betrieb", "grafana", "alarmregeln.json");
const BETRIEBSREGELN = path.join("docs", "betrieb", "grafana", "betriebsregeln.json");
const SEITEN = path.join("docs", "betrieb", "alarme");
const UIDS = ["anruf-erfolgsquote", "anruf-annahmezeit", "anruf-abbruchrate"];
const QUELLEN = path.join("src", "utils");

const NO_DATA_STATE_VOR_DER_UMSTELLUNG = {
  "http-dauer-p95": "ohne Feld",
  "eventloop-p99": "ohne Feld",
  "db-pool-wartend": "ohne Feld",
  "anbieter-fehlerquote": "ohne Feld",
  "anruf-frist-versaeumt": "ohne Feld",
  "anrufkosten-fehlen": "ohne Feld",
  "transkript-ueberfaellig": "OK",
  "abgewiesene-aufrufe": "OK",
  "anruf-erfolgsquote": "OK",
  "anruf-annahmezeit": "OK",
  "anruf-abbruchrate": "OK",
  "heartbeat-fehlt": "Alerting",
  "warteschlange-alter": "OK",
  "kapazitaet-leitungen": "OK",
  "datenbank-speichern-fehlt": "OK",
  "stripe-zwei-abos": "OK",
  "nummernkauf-aufgegeben": "OK",
};

function kopiere() {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "anruf-burnrate-"));
  fs.mkdirSync(path.join(wurzel, "docs", "betrieb", "grafana"), { recursive: true });
  for (const datei of [ANRUFREGELN, ALARMREGELN, BETRIEBSREGELN]) {
    fs.copyFileSync(path.join(ROOT, datei), path.join(wurzel, datei));
  }
  fs.cpSync(path.join(ROOT, SEITEN), path.join(wurzel, SEITEN), { recursive: true });
  fs.cpSync(path.join(ROOT, QUELLEN), path.join(wurzel, QUELLEN), { recursive: true });
  return wurzel;
}

function probe(fenster) {
  const daten = Object.fromEntries(UIDS.map((uid) => [uid, fenster]));
  const lauf = spawnSync(
    process.execPath,
    [SKRIPT, "--wurzel", kopiere(), "--probe", JSON.stringify(daten)],
    { encoding: "utf8" },
  );
  assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
  return JSON.parse(lauf.stdout);
}

function fensterwerte(quote, anrufe) {
  return Object.fromEntries(["1h", "5m", "6h", "30m"].map((name) => [name, { quote, anrufe }]));
}

function ausdruck(uid) {
  const lauf = spawnSync(process.execPath, [SKRIPT, "--wurzel", kopiere(), "--regeln"], { encoding: "utf8" });
  assert.equal(lauf.status, 0, lauf.stderr);
  return JSON.parse(lauf.stdout).find((regel) => regel.uid === uid).expr;
}

const VERGLEICHE = {
  "=": (ist, soll) => ist === soll,
  "!=": (ist, soll) => ist !== soll,
  "=~": (ist, soll) => new RegExp(`^(?:${soll})$`).test(ist),
  "!~": (ist, soll) => !new RegExp(`^(?:${soll})$`).test(ist),
};

function zaehlt(filter, anruf) {
  return [...filter.matchAll(/(\w+)(=~|!~|!=|=)"([^"]*)"/g)].every(([, name, vergleich, soll]) =>
    VERGLEICHE[vergleich](anruf[name] ?? "", soll),
  );
}

function beendeteAnrufeJeQuote(expr) {
  const summe = String.raw`sum\(increase\(hermes_call_ended_total(\{[^}]*\})?\[\w+\]\)\)`;
  return [...expr.matchAll(new RegExp(`${summe} / ${summe}`, "g"))].map(([, fehler = "", gesamt = ""]) => ({
    fehler,
    gesamt,
  }));
}

describe("Anruf-Alarme mit Burn-Rate", () => {
  it("hohe Fehlerquote löst im schnellen Fensterpaar aus", () => {
    const ausgeloest = probe(fensterwerte(0.2, 20));
    assert.deepEqual(
      ausgeloest.map((eintrag) => eintrag.uid).sort(),
      [...UIDS].sort(),
    );
    assert.deepEqual(
      ausgeloest.map((eintrag) => eintrag.fenster),
      ["1h+5m", "1h+5m", "1h+5m"],
    );
  });

  it("mäßige Dauer-Fehlerquote löst im langsamen Fensterpaar aus", () => {
    const fenster = { ...fensterwerte(0.07, 300), "5m": { quote: 0.001, anrufe: 5 } };
    const ausgeloest = probe(fenster);
    assert.deepEqual(
      ausgeloest.map((eintrag) => eintrag.fenster),
      ["6h+30m", "6h+30m", "6h+30m"],
    );
  });

  it("gute Quote löst nicht aus", () => {
    assert.deepEqual(probe(fensterwerte(0.001, 500)), []);
    assert.deepEqual(probe(fensterwerte(0.144, 500)).filter((e) => e.fenster === "1h+5m"), []);
    assert.deepEqual(probe(fensterwerte(0.06, 500)), []);
  });

  it("schlechte Quote bei unter 20 Anrufen löst nicht aus", () => {
    assert.deepEqual(probe(fensterwerte(0.5, 19)), []);
  });

  it("nur kurzes Fenster schlecht löst nicht aus", () => {
    const kurzSchlecht = { ...fensterwerte(0.001, 500), "5m": { quote: 0.5, anrufe: 50 } };
    assert.deepEqual(probe(kurzSchlecht), []);
    const langSchlecht = { ...fensterwerte(0.001, 500), "1h": { quote: 0.5, anrufe: 500 } };
    assert.deepEqual(probe(langSchlecht), []);
  });

  it("Ausdruck weicht von den Burn-Rate-Angaben ab wird gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, ANRUFREGELN);
    const regeln = JSON.parse(fs.readFileSync(datei, "utf8"));
    const { burnrate } = regeln[1];
    const schnellesPaar = burnrate.fenster[0];
    schnellesPaar[2] = 10;
    fs.writeFileSync(datei, JSON.stringify(regeln));
    const lauf = spawnSync(process.execPath, [SKRIPT, "--wurzel", wurzel], { encoding: "utf8" });
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /anruf-annahmezeit: expr weicht von burnrate ab/);
    assert.doesNotMatch(lauf.stderr, /anruf-erfolgsquote/);
  });

  it("echte anrufregeln.json enthält anruf-erfolgsquote, anruf-annahmezeit, anruf-abbruchrate und meldet über die Standard-Notification-Policy", () => {
    const wurzel = kopiere();
    const lauf = spawnSync(process.execPath, [SKRIPT, "--wurzel", wurzel], { encoding: "utf8" });
    assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
    const regeln = JSON.parse(fs.readFileSync(path.join(wurzel, ANRUFREGELN), "utf8"));
    assert.deepEqual(
      regeln.map((regel) => regel.uid),
      UIDS,
    );
    assert.deepEqual(
      regeln.filter((regel) => "notification_settings" in regel).map((regel) => regel.uid),
      [],
      "keine Anrufregel nennt einen Empfänger, jede meldet über die Standard-Notification-Policy",
    );
    for (const uid of UIDS) {
      assert.ok(fs.existsSync(path.join(wurzel, SEITEN, `${uid}.md`)), uid);
    }
  });

  it("keine Regel in alarmregeln.json, anrufregeln.json und betriebsregeln.json nennt einen Empfänger, noDataState bleibt", () => {
    const wurzel = kopiere();
    const regeln = [ALARMREGELN, ANRUFREGELN, BETRIEBSREGELN].flatMap((datei) =>
      JSON.parse(fs.readFileSync(path.join(wurzel, datei), "utf8")).map((regel) => ({
        datei: path.basename(datei),
        regel,
      })),
    );
    assert.deepEqual(
      regeln
        .filter(({ regel }) => "notification_settings" in regel)
        .map(({ datei, regel }) => `${datei}: ${regel.uid}`),
      [],
      "keine Regel nennt einen Empfänger, jede meldet über die Standard-Notification-Policy",
    );
    assert.deepEqual(
      Object.fromEntries(regeln.map(({ regel }) => [regel.uid, regel.noDataState ?? "ohne Feld"])),
      NO_DATA_STATE_VOR_DER_UMSTELLUNG,
      "noDataState jeder Regel bleibt wie vor der Umstellung",
    );
  });

});

describe("Anrufregeln: fehlende Daten und was als Fehler zählt", () => {
  it("fehlt noDataState in einer Anrufregel, meldet das Skript genau diese Regel", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, ANRUFREGELN);
    const regeln = JSON.parse(fs.readFileSync(datei, "utf8"));
    delete regeln.find((regel) => regel.uid === "anruf-annahmezeit").noDataState;
    fs.writeFileSync(datei, JSON.stringify(regeln));
    const lauf = spawnSync(process.execPath, [SKRIPT, "--wurzel", wurzel], { encoding: "utf8" });
    assert.equal(lauf.status, 1);
    assert.equal(lauf.stderr.trim(), "anruf-annahmezeit: noDataState muss OK sein");
  });

  it("Erfolgsquote: nicht angenommene und besetzte Anrufe sind kein Fehler, gescheiterte schon", () => {
    const quoten = beendeteAnrufeJeQuote(ausdruck("anruf-erfolgsquote"));
    assert.equal(quoten.length, 4, "je Zeitfenster eine Fehlerquote der beendeten Anrufe");
    const faelle = [
      [{ ergebnis: "failed", grund: "no-answer" }, false],
      [{ ergebnis: "failed", grund: "busy" }, false],
      [{ ergebnis: "failed", grund: "keiner" }, false],
      [{ ergebnis: "completed", grund: "keiner" }, false],
      [{ ergebnis: "failed", grund: "not-placed" }, true],
      [{ ergebnis: "failed", grund: "at-capacity" }, true],
      [{ ergebnis: "failed", grund: "sonstig" }, true],
    ];
    for (const { fehler, gesamt } of quoten) {
      for (const [anruf, istFehler] of faelle) {
        const name = `${anruf.ergebnis}, ${anruf.grund}`;
        assert.equal(zaehlt(fehler, anruf), istFehler, `${name}: als Fehler gezählt`);
        assert.equal(zaehlt(gesamt, anruf), true, `${name}: unter allen beendeten Anrufen gezählt`);
      }
    }
  });
});
