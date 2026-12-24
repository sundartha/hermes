import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import {
  ONLINE_WIDERRUF_SATZ,
  SATZ_DAVOR,
  ohneUmbruch,
} from "../../../test/helpers/online-widerruf.js";

const SEITEN = Object.freeze({
  de: {
    agb: "agb/index.html",
    datenschutz: "datenschutz/index.html",
    belehrung: "Widerrufsrecht für Verbraucher",
    daten: "Nutzungs- und Zahlungsdaten",
    zwecke: "Zwecke und Rechtsgrundlagen",
    empfaenger: "Empfänger und Auftragsverarbeiter",
    speicherdauer: "Speicherdauer",
    widerruf: /Widerruf/,
  },
  en: {
    agb: "legal/terms/index.html",
    datenschutz: "legal/privacy/index.html",
    belehrung: "Right of withdrawal for consumers",
    daten: "Usage and payment data",
    zwecke: "Purposes and legal bases",
    empfaenger: "Recipients and processors",
    speicherdauer: "Retention period",
    widerruf: /withdrawal/i,
  },
});

const DATEN = Object.freeze({
  de: [
    ["Name", /\bName/],
    ["Angabe zum Vertrag", /Vertrag/],
    ["E-Mail-Adresse", /E-Mail-Adresse/],
    ["Sprache", /Sprache/],
    ["Zeitpunkt des Eingangs", /Eingang|eingegangen/],
    ["Zeitpunkt des Rückgängigmachens", /rückgängig/i],
    ["Abgleich der E-Mail-Adresse mit dem Kundenkonto", /Kundenkonto/],
  ],
  en: [
    ["name", /\bname/i],
    ["information on the contract", /contract/i],
    ["email address", /email address/i],
    ["language", /language/i],
    ["time of receipt", /receipt|received/i],
    ["time of undoing", /undo|undone|revers/i],
    ["matching the email address with the customer account", /customer account/i],
  ],
});

const ZWECKE = Object.freeze({
  de: [
    ["entgegennehmen oder annehmen", /entgegen|annehm|angenommen|Annahme/i],
    ["bestätigen", /bestätig/i],
    ["bearbeiten", /bearbeit/i],
    ["nachweisen", /nachweis/i],
    ["Rechtsgrundlage Art. 6 Abs. 1 lit. c DSGVO", /Art\. 6 Abs\. 1 lit\. c DSGVO/],
    ["§ 356a BGB", /§ 356a BGB/],
    ["Rechtsgrundlage lit. f", /lit\. f\b/],
  ],
  en: [
    ["receive or accept", /receiv|accept/i],
    ["confirm", /confirm|acknowledg/i],
    ["process", /process|handl/i],
    ["prove", /prove|proof|evidence/i],
    ["legal basis Art. 6(1)(c) GDPR", /Art\. 6\(1\)\(c\) GDPR/],
    ["Section 356a BGB", /356a BGB/],
    ["legal basis (f)", /6\(1\)\(f\)|\(f\)/],
  ],
});
const SATZGRENZE_NICHT_IN_ABKUERZUNGEN = /(?<=[.;])\s+(?=[A-ZÄÖÜ][a-zäöü])/u;
const saetze = (text) => text.split(SATZGRENZE_NICHT_IN_ABKUERZUNGEN);

let workDir;
let distDir;

before(() => {
  ({ workDir, distDir } = buildSite("rechtstexte-widerruf-", "dist", {
    env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://gateway.example" },
  }));
});

after(() => removeBuild(workDir));

function seite(pfad) {
  const window = new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
    },
  });
  return new window.DOMParser().parseFromString(
    readFileSync(join(distDir, pfad), "utf8"),
    "text/html",
  );
}

function abschnitt(pfad, ueberschrift) {
  const ueberschriften = [...seite(pfad).querySelectorAll("main h2")];
  const h2 = ueberschriften.find((node) => node.textContent.trim() === ueberschrift);
  assert.ok(h2, `Testaufbau: ${pfad} hat den Abschnitt „${ueberschrift}“`);
  return ohneUmbruch(h2.nextElementSibling?.textContent ?? "");
}

function saetzeZumWiderruf(text, sprache) {
  const nenntWiderruf = SEITEN[sprache].widerruf;
  return saetze(text)
    .filter((satz) => nenntWiderruf.test(satz))
    .join(" ");
}

function fehlendeIn(text, liste) {
  return liste.filter(([, muster]) => !muster.test(text)).map(([name]) => name);
}

for (const sprache of ["de", "en"]) {
  const seiten = SEITEN[sprache];

  test(`${sprache}: In ${seiten.agb} folgt in der Widerrufsbelehrung direkt auf den Hinweis zum Muster-Widerrufsformular wörtlich der gesetzliche Satz zum Online-Widerruf unter https://sundartha.com/widerruf`, () => {
    const belehrung = abschnitt(seiten.agb, seiten.belehrung);
    const satz = ONLINE_WIDERRUF_SATZ[sprache];
    assert.ok(
      belehrung.includes(satz),
      `der Satz zum Online-Widerruf fehlt in der Belehrung: „${satz}“`,
    );
    assert.equal(
      belehrung.split(satz).length - 1,
      1,
      "der Satz steht genau einmal in der Belehrung",
    );
    assert.ok(
      belehrung.includes(`${SATZ_DAVOR[sprache]} ${satz}`),
      `der Satz steht direkt nach „${SATZ_DAVOR[sprache]}“, nicht an anderer Stelle (etwa hinter dem Muster-Widerrufsformular)`,
    );
  });

  test(`${sprache}: Die Widerrufsbelehrung in ${seiten.agb} trägt weder [OFFEN], [OPEN] noch „(in Gründung)“`, () => {
    const belehrung = abschnitt(seiten.agb, seiten.belehrung);
    for (const marke of ["[OFFEN", "[OPEN", "(in Gründung)"]) {
      assert.ok(!belehrung.includes(marke), `die Belehrung enthält „${marke}“`);
    }
  });

  test(`${sprache}: ${seiten.datenschutz} nennt unter „${seiten.daten}“ die Daten eines Widerrufs: Name, Vertrag, E-Mail-Adresse, Sprache, Eingang, Rückgängigmachen und den Abgleich mit dem Kundenkonto`, () => {
    const zumWiderruf = saetzeZumWiderruf(abschnitt(seiten.datenschutz, seiten.daten), sprache);
    assert.ok(zumWiderruf, `unter „${seiten.daten}“ steht kein Satz zum Widerruf`);
    assert.deepEqual(
      fehlendeIn(zumWiderruf, DATEN[sprache]),
      [],
      `in den Sätzen zum Widerruf fehlen diese Daten: „${zumWiderruf}“`,
    );
  });

  test(`${sprache}: ${seiten.datenschutz} nennt unter „${seiten.zwecke}“ den Zweck des Widerrufs (annehmen, bestätigen, bearbeiten, nachweisen) mit Rechtsgrundlage lit. c mit § 356a BGB und lit. f`, () => {
    const zumWiderruf = saetzeZumWiderruf(abschnitt(seiten.datenschutz, seiten.zwecke), sprache);
    assert.ok(zumWiderruf, `unter „${seiten.zwecke}“ steht kein Satz zum Widerruf`);
    assert.deepEqual(
      fehlendeIn(zumWiderruf, ZWECKE[sprache]),
      [],
      `in den Sätzen zum Widerruf fehlt: „${zumWiderruf}“`,
    );
  });

  test(`${sprache}: ${seiten.datenschutz} nennt unter „${seiten.speicherdauer}“ die Löschung sechs Jahre nach Ende des Jahres, in dem der Widerruf eingegangen ist`, () => {
    const zumWiderruf = saetzeZumWiderruf(
      abschnitt(seiten.datenschutz, seiten.speicherdauer),
      sprache,
    );
    assert.ok(zumWiderruf, `unter „${seiten.speicherdauer}“ steht kein Satz zum Widerruf`);
    const frist =
      sprache === "de"
        ? /sechs Jahre[^.]*(Ende des (Kalender)?[Jj]ahres|Jahresende)/
        : /six years[^.]*end of the (calendar )?year/i;
    assert.match(zumWiderruf, frist, "die Frist „sechs Jahre nach Ende des Eingangsjahres“ fehlt");
  });

  test(`${sprache}: ${seiten.datenschutz} nennt beim E-Mail-Versand über Brevo auch die Eingangsbestätigung und die Mails zum Widerruf`, () => {
    const empfaenger = abschnitt(seiten.datenschutz, seiten.empfaenger);
    const brevo = empfaenger.split(" — ").find((eintrag) => eintrag.includes("Brevo"));
    assert.ok(brevo, `Testaufbau: unter „${seiten.empfaenger}“ gibt es einen Eintrag zu Brevo`);
    assert.match(
      brevo,
      seiten.widerruf,
      `der Eintrag zu Brevo nennt den Widerruf nicht: „${brevo}“`,
    );
    assert.match(
      brevo,
      sprache === "de"
        ? /Eingangsbestätigung/
        : /acknowledgement of receipt|confirmation of receipt/i,
      `der Eintrag zu Brevo nennt die Eingangsbestätigung nicht: „${brevo}“`,
    );
  });
}
