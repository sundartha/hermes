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

const GESPRAECH_AUF_DER_WEBSITE = Object.freeze({
  de: {
    abschnitt: "Wenn du auf der Website mit Hermes sprichst",
    text: "Auf der Startseite kannst du einen Anruf annehmen und mit Hermes sprechen. Erst wenn du annimmst, fragt dein Browser nach dem Mikrofon, und erst dann wird eine Verbindung zu ElevenLabs (USA) aufgebaut, dem Dienst, der das Gespräch technisch führt. Dabei werden deine Stimme während des Gesprächs, das Wortprotokoll und deine IP-Adresse verarbeitet. Wir zeichnen den Ton nicht auf. Das Wortprotokoll wird nach 30 Tagen gelöscht. In deinem Browser merken wir uns nur, wie viele Gespräche du heute geführt hast (Eintrag „hermes-gespraeche“ im lokalen Speicher, ohne Bezug zu deiner Person). Grundlage ist deine Einwilligung (Art. 6 Abs. 1 Buchst. a DSGVO), die du mit dem Annehmen und der Freigabe des Mikrofons gibst; du kannst jederzeit auflegen. Bitte nenne im Gespräch keine persönlichen Daten.",
    verweise: [
      {
        in: "Cookies und lokale Speicherung",
        satz: "Zum Eintrag „hermes-gespraeche“ siehe den Abschnitt „Wenn du auf der Website mit Hermes sprichst“.",
      },
      {
        in: "Speicherdauer",
        satz: "Für Gespräche auf der Website gilt der Abschnitt „Wenn du auf der Website mit Hermes sprichst“.",
      },
    ],
  },
  en: {
    abschnitt: "When you talk to Hermes on the website",
    text: "On the home page you can pick up a call and talk to Hermes. Only when you pick up does your browser ask for the microphone, and only then is a connection made to ElevenLabs (USA), the service that technically runs the conversation. Your voice during the conversation, the transcript and your IP address are processed. We do not record the audio. The transcript is deleted after 30 days. In your browser we only remember how many conversations you have had today (entry “hermes-gespraeche” in local storage, not linked to you). The legal basis is your consent (Art. 6(1)(a) GDPR), which you give by picking up and allowing the microphone; you can hang up at any time. Please do not share personal data in the conversation.",
    verweise: [
      {
        in: "Cookies and local storage",
        satz: "For the entry “hermes-gespraeche”, see the section “When you talk to Hermes on the website”.",
      },
      {
        in: "Retention period",
        satz: "For conversations on the website, see the section “When you talk to Hermes on the website”.",
      },
    ],
  },
});

const FREIGEGEBENER_TEXT_ZUR_STATISTIK = Object.freeze({
  de: {
    zweckNach: "Länderbeschränkungen für ausgehende Anrufe und Budgetgrenzen.",
    zweck:
      "Ebenfalls auf ein berechtigtes Interesse (Art. 6 Abs. 1 lit. f DSGVO) stützen wir Statistiken, mit denen wir den Dienst verbessern. Dafür zählen wir Konto- und Anrufdaten zu Summen zusammen, zum Beispiel wie viele Anrufe in einer Woche ein Ergebnis hatten. Die Summen enthalten keine Namen, Rufnummern oder Gesprächsinhalte und lassen keinen Rückschluss auf einzelne Personen zu.",
    speicherdauer:
      "Die Summen aus den Statistiken, mit denen wir den Dienst verbessern, speichern wir ohne Frist, auch wenn die Anrufe, aus denen sie entstanden sind, gelöscht sind.",
    speicherdauerVor:
      "Für Gespräche auf der Website gilt der Abschnitt „Wenn du auf der Website mit Hermes sprichst“.",
  },
  en: {
    zweckNach: "and budget limits — on a legitimate interest (Art. 6(1)(f) GDPR).",
    zweck:
      "We also rely on a legitimate interest (Art. 6(1)(f) GDPR) for statistics that help us improve the service. For this we add up account and call data into totals, for example how many calls in a week produced a result. The totals contain no names, phone numbers or call content and do not allow conclusions about individual people.",
    speicherdauer:
      "We store the totals from the statistics that help us improve the service without a time limit, even after the calls they were derived from have been deleted.",
    speicherdauerVor:
      "For conversations on the website, see the section “When you talk to Hermes on the website”.",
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

function abschnitt(pfad, ueberschrift, teil = "main") {
  const ueberschriften = [...seite(pfad).querySelectorAll(`${teil} h2`)];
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

  test(`${sprache}: ${pfad} sagt „ohne Einwilligung“ nur über das Sitzungs-Cookie der Anmeldung, nicht über Cookies von Stripe`, () => {
    assert.ok(
      abschnitt(pfad, stripe.abschnitt, teil).includes(stripe.ohneEinwilligung),
      `der Satz zur Einwilligung folgt nicht mehr direkt auf den zum Sitzungs-Cookie: „${stripe.ohneEinwilligung}“`,
    );
  });
}

for (const { sprache, pfad, teil } of DATENSCHUTZSEITEN_JE_SPRACHE) {
  const gespraech = GESPRAECH_AUF_DER_WEBSITE[sprache];

  test(`${sprache}: ${pfad} erklärt im freigegebenen Wortlaut, was beim Gespräch mit Hermes auf der Website mit Mikrofon, Stimme und Wortprotokoll geschieht`, () => {
    const ueberschriften = [...seite(pfad).querySelectorAll(`${teil} h2`)].map((h2) => h2.textContent.trim());
    assert.equal(
      ueberschriften.filter((ueberschrift) => ueberschrift === gespraech.abschnitt).length,
      1,
      `der Abschnitt „${gespraech.abschnitt}“ fehlt oder steht mehrfach da`,
    );
    assert.equal(abschnitt(pfad, gespraech.abschnitt, teil), gespraech.text);
  });

  for (const verweis of gespraech.verweise) {
    test(`${sprache}: ${pfad} verweist am Ende von „${verweis.in}“ auf den Abschnitt zum Gespräch auf der Website, für das andere Angaben gelten`, () => {
      const text = abschnitt(pfad, verweis.in, teil);
      assert.ok(text.endsWith(` ${verweis.satz}`), `am Ende fehlt „${verweis.satz}“`);
    });
  }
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
    assert.ok(
      text.includes(`${statistik.zweckNach} ${statistik.zweck}`),
      `der Text zur Statistik steht nicht direkt nach „${statistik.zweckNach}“`,
    );
  });

  test(`${sprache}: datenschutz/index.html sagt unter „${speicherdauer}“ genau einmal, dass die Summen der Statistik ohne Frist gespeichert bleiben, auch wenn die Anrufe gelöscht sind`, () => {
    const text = abschnitt("datenschutz/index.html", speicherdauer, teil);
    assert.equal(
      anzahl(text, statistik.speicherdauer),
      1,
      `unter „${speicherdauer}“ fehlt der Satz zu den Summen der Statistik oder steht dort mehrfach: „${statistik.speicherdauer}“`,
    );
    assert.ok(
      text.includes(`${statistik.speicherdauer} ${statistik.speicherdauerVor}`),
      `der Satz zu den Summen steht nicht direkt vor „${statistik.speicherdauerVor}“`,
    );
  });
}

test("de: datenschutz/index.html nennt in der Schlussnotiz den Monat, in dem die Angaben zur Statistik ergänzt wurden", () => {
  const absaetze = [
    ...seite("datenschutz/index.html").querySelectorAll('main div[data-lang-only="de"] p'),
  ];
  const notiz = ohneUmbruch(absaetze.at(-1)?.textContent ?? "");
  const erwartet =
    "die übrigen folgen aus der Konfiguration des Dienstes. Die Angaben zu Statistiken zur Verbesserung des Dienstes wurden im Dezember 2026 ergänzt.";
  assert.ok(notiz.includes(erwartet), `in der Schlussnotiz fehlt „${erwartet}“, dort steht: „${notiz}“`);
});
