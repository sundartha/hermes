import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";

const DATEIEN = ["src/server.js", "src/utils/zeit.ts", "src/billing/activation.ts", "src/auth/login.ts", "src/worker/provisioning.ts"];

const ABRECHNUNG_NACH_ANMELDUNG = { von: "src/billing/activation.ts", nach: "src/auth/login.ts" };
const NUMMERN_NACH_ANMELDUNG = { von: "src/worker/provisioning.ts", nach: "src/auth/login.ts" };
const ABRECHNUNG_NACH_BASIS = { von: "src/billing/activation.ts", nach: "src/utils/zeit.ts" };

function fixtureKarte(altlast) {
  return {
    schichten: [["basis"], ["abrechnung", "anmeldung", "nummern"], ["start"]],
    bausteine: [
      { baustein: "start", zweck: "Start", quellen: ["src/server.js"], eingaenge: [], nutzt: [] },
      { baustein: "basis", zweck: "Basis", quellen: ["src/utils/"], eingaenge: "alle", nutzt: [] },
      { baustein: "abrechnung", zweck: "Abrechnung", quellen: ["src/billing/"], eingaenge: ["src/billing/activation.ts"], nutzt: [] },
      { baustein: "anmeldung", zweck: "Anmeldung", quellen: ["src/auth/"], eingaenge: ["src/auth/login.ts"], nutzt: [] },
      { baustein: "nummern", zweck: "Nummern", quellen: ["src/worker/"], eingaenge: ["src/worker/provisioning.ts"], nutzt: ["anmeldung"] },
    ],
    altlast,
    javascriptBestand: ["src/server.js"],
  };
}

function befundZeilen(altlast, importe) {
  const ergebnis = bausteinPruefung(karteAus(fixtureKarte(altlast)), { dateien: DATEIEN, importe });
  return Object.values(ergebnis).filter(Array.isArray).flat();
}

function streichZeilen(zeilen, von, nach) {
  return zeilen.filter((zeile) => zeile.includes(von) && zeile.includes(nach) && zeile.includes("streichen"));
}

test("ein Altlast-Paar ohne Import zwischen seinen Bausteinen macht die Prüfung rot mit beiden Namen und „streichen“", () => {
  const zeilen = befundZeilen([{ von: "abrechnung", nach: "anmeldung" }], []);
  assert.equal(streichZeilen(zeilen, "abrechnung", "anmeldung").length, 1, `erwartet genau eine Zeile mit abrechnung, anmeldung und „streichen“, bekommen: ${JSON.stringify(zeilen)}`);
});

test("ein Altlast-Paar, dessen Import inzwischen über nutzt erlaubt ist, macht die Prüfung rot mit beiden Namen und „streichen“", () => {
  const zeilen = befundZeilen([{ von: "nummern", nach: "anmeldung" }], [NUMMERN_NACH_ANMELDUNG]);
  assert.equal(streichZeilen(zeilen, "nummern", "anmeldung").length, 1, `erwartet genau eine Zeile mit nummern, anmeldung und „streichen“, bekommen: ${JSON.stringify(zeilen)}`);
});

test("ein Altlast-Paar, dessen Import inzwischen über die Schichtfolge erlaubt ist, macht die Prüfung rot mit beiden Namen und „streichen“", () => {
  const zeilen = befundZeilen([{ von: "abrechnung", nach: "basis" }], [ABRECHNUNG_NACH_BASIS]);
  assert.equal(streichZeilen(zeilen, "abrechnung", "basis").length, 1, `erwartet genau eine Zeile mit abrechnung, basis und „streichen“, bekommen: ${JSON.stringify(zeilen)}`);
});

test("nach dem Streichen des erledigten Altlast-Paars ist die Prüfung ohne Befund", () => {
  assert.deepEqual(befundZeilen([], [NUMMERN_NACH_ANMELDUNG, ABRECHNUNG_NACH_BASIS]), []);
});

test("ein Altlast-Paar mit bestehendem, nicht erlaubtem Import erzeugt keine Zeile zum Streichen", () => {
  const zeilen = befundZeilen([{ von: "abrechnung", nach: "anmeldung" }], [ABRECHNUNG_NACH_ANMELDUNG]);
  assert.deepEqual(streichZeilen(zeilen, "abrechnung", "anmeldung"), []);
  assert.deepEqual(zeilen, []);
});
