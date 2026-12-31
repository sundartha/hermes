import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { pruefeAlarme, probeAnrufregeln } from "../../scripts/betrieb-pruefen.mjs";
import { ROOT } from "../helpers.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const ANRUFREGELN = path.join("docs", "betrieb", "grafana", "anrufregeln.json");
const ALARMREGELN = path.join("docs", "betrieb", "grafana", "alarmregeln.json");
const BETRIEBSREGELN = path.join("docs", "betrieb", "grafana", "betriebsregeln.json");
const SEITEN = path.join("docs", "betrieb", "alarme");
const UIDS = ["anruf-erfolgsquote", "anruf-annahmezeit", "anruf-abbruchrate"];
const QUELLEN = path.join("src", "utils");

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

const regelnAus = (wurzel, datei) => JSON.parse(fs.readFileSync(path.join(wurzel, datei), "utf8"));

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

const jeAnrufregel = (fenster) => Object.fromEntries(UIDS.map((uid) => [uid, fenster]));
const alleMelden = (fenster) => UIDS.map((uid) => ({ uid, fenster }));

describe("Anruf-Alarme mit Burn-Rate", () => {
  for (const [lage, fenster, gemeldet] of [
    ["20 % Fehler bei 20 Anrufen lösen im schnellen Fensterpaar aus", fensterwerte(0.2, 20), alleMelden("1h+5m")],
    ["genau 14,4 % Fehler lösen erst im langsamen Fensterpaar aus", fensterwerte(0.144, 500), alleMelden("6h+30m")],
    [
      "7 % Fehler auf Dauer lösen im langsamen Fensterpaar aus, auch wenn die letzten 5 Minuten gut waren",
      { ...fensterwerte(0.07, 300), "5m": { quote: 0.001, anrufe: 5 } },
      alleMelden("6h+30m"),
    ],
    ["genau 6 % Fehler lösen nicht aus", fensterwerte(0.06, 500), []],
    ["0,1 % Fehler lösen nicht aus", fensterwerte(0.001, 500), []],
    ["50 % Fehler bei 19 Anrufen lösen nicht aus", fensterwerte(0.5, 19), []],
    ["50 % Fehler nur in den letzten 5 Minuten lösen nicht aus", { ...fensterwerte(0.001, 500), "5m": { quote: 0.5, anrufe: 50 } }, []],
    ["50 % Fehler nur in der ganzen Stunde lösen nicht aus", { ...fensterwerte(0.001, 500), "1h": { quote: 0.5, anrufe: 500 } }, []],
  ]) {
    it(`Erfolgsquote, Annahmezeit und Abbruchrate: ${lage}`, () => {
      assert.deepEqual(probeAnrufregeln(ROOT, jeAnrufregel(fenster)), gemeldet);
    });
  }

  it("betrieb-pruefen.mjs --probe nennt zu den angegebenen Quoten die Alarme, die auslösen", () => {
    const lauf = spawnSync(process.execPath, [SKRIPT, "--probe", JSON.stringify({ "anruf-annahmezeit": fensterwerte(0.2, 20) })], { encoding: "utf8" });
    assert.equal(lauf.status, 0, lauf.stderr);
    assert.deepEqual(JSON.parse(lauf.stdout), [{ uid: "anruf-annahmezeit", fenster: "1h+5m" }]);
  });

  it("Weicht der Ausdruck einer Anrufregel von ihren Burn-Rate-Angaben ab, wird genau diese Regel gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, ANRUFREGELN);
    const regeln = JSON.parse(fs.readFileSync(datei, "utf8"));
    const { burnrate } = regeln.find((regel) => regel.uid === "anruf-annahmezeit");
    const [schnellesPaar] = burnrate.fenster;
    schnellesPaar[2] = 10;
    fs.writeFileSync(datei, JSON.stringify(regeln));
    assert.deepEqual(pruefeAlarme(wurzel), ["anruf-annahmezeit: expr weicht von burnrate ab"]);
  });

  it("Keine Alarmregel nennt einen eigenen Empfänger, jede meldet über die Standard-Notification-Policy", () => {
    const wurzel = kopiere();
    const regeln = [ALARMREGELN, ANRUFREGELN, BETRIEBSREGELN].flatMap((datei) => regelnAus(wurzel, datei));
    const mitEmpfaenger = regeln.filter((regel) => "notification_settings" in regel);
    assert.deepEqual(mitEmpfaenger.map((regel) => regel.uid), []);
  });

  it("Fehlen Daten, melden überfällige Transkripte und abgewiesene Aufrufe nichts", () => {
    const ohneDaten = Object.fromEntries(regelnAus(kopiere(), ALARMREGELN).map((regel) => [regel.uid, regel.noDataState]));
    const { "transkript-ueberfaellig": transkripte, "abgewiesene-aufrufe": aufrufe } = ohneDaten;
    assert.deepEqual({ transkripte, aufrufe }, { transkripte: "OK", aufrufe: "OK" });
  });
});

describe("Anrufregeln: fehlende Daten und was als Fehler zählt", () => {
  it("fehlt noDataState in einer Anrufregel, wird genau diese Regel gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, ANRUFREGELN);
    const regeln = JSON.parse(fs.readFileSync(datei, "utf8"));
    delete regeln.find((regel) => regel.uid === "anruf-annahmezeit").noDataState;
    fs.writeFileSync(datei, JSON.stringify(regeln));
    assert.deepEqual(pruefeAlarme(wurzel), ["anruf-annahmezeit: noDataState muss OK sein"]);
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
