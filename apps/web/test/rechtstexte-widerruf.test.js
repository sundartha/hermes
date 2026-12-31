import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { builtSite, removeBuild } from "./gebaute-seite.js";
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
    daten: "Welche Daten wir von Kunden verarbeiten",
    zwecke: "Wofür und auf welcher Grundlage",
    empfaenger: "Wer Daten bekommt",
    speicherdauer: "Wie lange wir speichern",
    widerruf: /Widerruf/,
  },
  en: {
    agb: "legal/terms/index.html",
    datenschutz: "legal/privacy/index.html",
    belehrung: "Right of withdrawal for consumers",
    daten: "Which customer data we process",
    zwecke: "Purposes and legal bases",
    empfaenger: "Who receives data",
    speicherdauer: "How long we keep data",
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

const FREIGEGEBENER_TEXT_ZU_STRIPE = Object.freeze({
  de: {
    abschnitt: "Cookies und lokale Speicherung",
    text: "Wenn du ein Abo buchst oder dein Zahlungsmittel änderst, lädt die Seite das Zahlungsfeld unseres Zahlungsdienstleisters Stripe. Stripe erhält dabei deine Zahlungsangaben, deine IP-Adresse und Angaben zu deinem Gerät und deiner Nutzung der Bezahlseite, um die Zahlung abzuwickeln und Betrug zu erkennen, und kann dafür Cookies auf deinem Gerät speichern. Auf anderen Seiten laden wir Stripe nicht.",
    ohneAusnahme: "Die Website selbst bindet keine",
    sonstNichtsFremdes:
      "Darüber hinaus bindet die Website keine Schriften, Skripte oder Bilder von fremden Servern ein.",
    ohneEinwilligung:
      "Im Kundenbereich kommt ein Sitzungs-Cookie hinzu, das dich nach der Anmeldung angemeldet hält. Diese Speicherung ist für die von dir ausdrücklich gewünschten Funktionen erforderlich und bedarf keiner Einwilligung",
  },
  en: {
    abschnitt: "Cookies and local storage",
    text: "When you subscribe or change your payment method, the page loads the payment field of our payment provider Stripe. Stripe receives your payment details, your IP address and information about your device and how you use the payment page in order to process the payment and detect fraud, and may store cookies on your device for this. We do not load Stripe on any other page.",
    ohneAusnahme: "The website itself does not embed",
    sonstNichtsFremdes:
      "Beyond that, the website does not embed any fonts, scripts or images from third-party servers.",
    ohneEinwilligung:
      "In the customer area, a session cookie is added that keeps you signed in after you sign in. This storage is necessary for the functions you have expressly requested and does not require consent",
  },
});

const KEINE_EINWILLIGUNG_NOETIG = Object.freeze({
  de: [
    "Diese Speicherung ist für die von dir ausdrücklich gewünschten Funktionen erforderlich und bedarf keiner Einwilligung (§ 25 Abs. 2 Nr. 2 TDDDG).",
    "Auch sie sind für die von dir gewünschten Funktionen erforderlich und brauchen keine Einwilligung (§ 25 Abs. 2 Nr. 2 TDDDG).",
  ],
  en: [
    "This storage is necessary for the functions you have expressly requested and does not require consent (Section 25(2) no. 2 TDDDG (German Telecommunications Digital Services Data Protection Act)).",
    "They are also necessary for the functions you have requested and do not require consent (section 25(2) no. 2 TDDDG).",
  ],
});

const FREIGEGEBENER_TEXT_ZUR_STATISTIK = Object.freeze({
  de: {
    zweck:
      "Ebenfalls auf ein berechtigtes Interesse (Art. 6 Abs. 1 lit. f DSGVO) stützen wir Statistiken, mit denen wir den Dienst verbessern. Dafür zählen wir Konto- und Anrufdaten zu Summen zusammen, zum Beispiel wie viele Anrufe in einer Woche ein Ergebnis hatten. Die Summen enthalten keine Namen, Rufnummern oder Gesprächsinhalte und lassen keinen Rückschluss auf einzelne Personen zu.",
    speicherdauer:
      "Die Summen aus den Statistiken, mit denen wir den Dienst verbessern, speichern wir ohne Frist, auch wenn die Anrufe, aus denen sie entstanden sind, gelöscht sind.",
  },
  en: {
    zweck:
      "We also rely on a legitimate interest (Art. 6(1)(f) GDPR) for statistics that help us improve the service. For this we add up account and call data into totals, for example how many calls in a week produced a result. The totals contain no names, phone numbers or call content and do not allow conclusions about individual people.",
    speicherdauer:
      "We store the totals from the statistics that help us improve the service without a time limit, even after the calls they were derived from have been deleted.",
  },
});

const DATENSCHUTZSEITEN_JE_SPRACHE = Object.freeze([
  { sprache: "de", pfad: "datenschutz/index.html", teil: 'main div[data-lang-only="de"]' },
  { sprache: "en", pfad: "datenschutz/index.html", teil: 'main div[data-lang-only="en"]' },
  { sprache: "de", pfad: "legal/privacy/index.html", teil: 'main div[data-lang-only="de"]' },
  { sprache: "en", pfad: "legal/privacy/index.html", teil: 'main div[data-lang-only="en"]' },
]);

const SATZGRENZE_NICHT_IN_ABKUERZUNGEN = /(?<=[.;])\s+(?=[A-ZÄÖÜ][a-zäöü])/u;
const saetze = (text) => text.split(SATZGRENZE_NICHT_IN_ABKUERZUNGEN);

let workDir;
let distDir;

before(() => {
  ({ workDir, distDir } = builtSite());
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

function inhalt(pfad, ueberschrift, teil = "main") {
  const ueberschriften = [...seite(pfad).querySelectorAll(`${teil} h2`)];
  const h2 = ueberschriften.find((node) => node.textContent.trim() === ueberschrift);
  assert.ok(h2, `Testaufbau: ${pfad} hat den Abschnitt „${ueberschrift}“`);
  return h2.nextElementSibling;
}

const ABSAETZE = "p, li";
const absaetze = (pfad, ueberschrift, teil) =>
  [...inhalt(pfad, ueberschrift, teil).querySelectorAll(ABSAETZE)].map((node) => ohneUmbruch(node.textContent));
const abschnitt = (pfad, ueberschrift, teil) => absaetze(pfad, ueberschrift, teil).join(" ");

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
    const brevo = absaetze(seiten.datenschutz, seiten.empfaenger).find((eintrag) => eintrag.startsWith("Brevo"));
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

const OHNE_EINWILLIGUNG = Object.freeze({
  de: /\b(keiner?|ohne)\b[^.;]*Einwilligung|Einwilligung[^.;]*\bnicht\b/i,
  en: /\b(not|no|without)\b[^.;]*\bconsent\b|\bconsent\b[^.;]*\bnot\b/i,
});
const saetzeOhneEinwilligung = (text, sprache) => saetze(text).filter((satz) => OHNE_EINWILLIGUNG[sprache].test(satz));

for (const { sprache, gefunden, uebergangen } of [
  {
    sprache: "de",
    gefunden: ["Auch dafür ist keine Einwilligung nötig.", "Das geht ohne deine Einwilligung.", "Dies bedarf keiner Einwilligung.", "Sie brauchen keine Einwilligung.", "Eine Einwilligung ist dafür nicht erforderlich."],
    uebergangen: "Solche Dienste laufen erst nach deiner Einwilligung.",
  },
  {
    sprache: "en",
    gefunden: ["No consent is needed for this either.", "This works without your consent.", "This does not require consent.", "They do not require consent.", "Your consent is not required for this."],
    uebergangen: "Such services will only run after your consent.",
  },
]) {
  test(`${sprache}: Die Suche nach „keine Einwilligung nötig“ findet jede übliche Wortstellung und übergeht „erst nach deiner Einwilligung“`, () => {
    assert.deepEqual(saetzeOhneEinwilligung([...gefunden, uebergangen].join(" "), sprache), gefunden);
  });
}

const anzahl = (text, gesucht) => text.split(gesucht).length - 1;

for (const { sprache, pfad, teil } of DATENSCHUTZSEITEN_JE_SPRACHE) {
  const stripe = FREIGEGEBENER_TEXT_ZU_STRIPE[sprache];

  test(`${sprache}: ${pfad} sagt genau einmal und im freigegebenen Wortlaut, wann die Seite das Zahlungsfeld von Stripe lädt und welche Daten Stripe dabei erhält`, () => {
    assert.equal(
      anzahl(abschnitt(pfad, stripe.abschnitt, teil), stripe.text),
      1,
      `unter „${stripe.abschnitt}“ fehlt der freigegebene Text zu Stripe oder steht dort mehrfach: „${stripe.text}“`,
    );
    assert.equal(
      anzahl(ohneUmbruch(seite(pfad).body.textContent), stripe.text),
      1,
      "der Text zu Stripe steht auf der ganzen Seite nur einmal",
    );
  });

  test(`${sprache}: ${pfad} behauptet nicht mehr, die Website lade gar nichts von fremden Servern, sondern nimmt das Zahlungsfeld von Stripe davon aus`, () => {
    const text = abschnitt(pfad, stripe.abschnitt, teil);
    assert.ok(
      !ohneUmbruch(seite(pfad).body.textContent).includes(stripe.ohneAusnahme),
      `die Seite widerspricht dem Zahlungsfeld von Stripe: „${stripe.ohneAusnahme} …“`,
    );
    assert.ok(
      text.includes(`${stripe.text} ${stripe.sonstNichtsFremdes}`),
      `direkt nach dem Text zu Stripe fehlt: „${stripe.sonstNichtsFremdes}“`,
    );
  });

  test(`${sprache}: ${pfad} sagt „keine Einwilligung nötig“ nur über das Sitzungs-Cookie und die kurzlebigen Einträge für Anmeldung und Kauf, nicht über Cookies von Stripe`, () => {
    const text = abschnitt(pfad, stripe.abschnitt, teil);
    assert.ok(
      text.includes(stripe.ohneEinwilligung),
      `der Satz zur Einwilligung folgt nicht mehr direkt auf den zum Sitzungs-Cookie: „${stripe.ohneEinwilligung}“`,
    );
    assert.deepEqual(saetzeOhneEinwilligung(text, sprache), KEINE_EINWILLIGUNG_NOETIG[sprache]);
  });
}

for (const sprache of ["de", "en"]) {
  const { zwecke, speicherdauer } = SEITEN[sprache];
  const statistik = FREIGEGEBENER_TEXT_ZUR_STATISTIK[sprache];
  const teil = `main div[data-lang-only="${sprache}"]`;

  test(`${sprache}: datenschutz/index.html nennt unter „${zwecke}“ genau einmal und im freigegebenen Wortlaut die Statistik zur Verbesserung des Dienstes und ihre Rechtsgrundlage`, () => {
    const text = abschnitt("datenschutz/index.html", zwecke, teil);
    assert.equal(
      anzahl(text, statistik.zweck),
      1,
      `unter „${zwecke}“ fehlt der freigegebene Text zur Statistik oder steht dort mehrfach: „${statistik.zweck}“`,
    );
  });

  test(`${sprache}: datenschutz/index.html sagt unter „${speicherdauer}“ genau einmal, dass die Summen der Statistik ohne Frist gespeichert bleiben, auch wenn die Anrufe gelöscht sind`, () => {
    const text = abschnitt("datenschutz/index.html", speicherdauer, teil);
    assert.equal(
      anzahl(text, statistik.speicherdauer),
      1,
      `unter „${speicherdauer}“ fehlt der Satz zu den Summen der Statistik oder steht dort mehrfach: „${statistik.speicherdauer}“`,
    );
  });
}
