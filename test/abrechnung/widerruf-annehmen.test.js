import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { pruefeFusszeile } from "../helpers/vertragsbestaetigung-teile.js";
import { angaben, EINGANG_ISO, starteHermesMitMail, starteHermesMitUhr, widerrufe, widerrufeAlsFormular } from "./widerruf-hilfen.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;
const EINGANG_DEUTSCH = "23.12.2026, 15:10 Uhr (deutsche Zeit)";
const EINGANG_ENGLISCH = "23 Dec 2026, 15:10 (German time)";
const NAME_MAX = 120;
const VERTRAG_MAX = 300;
const EMAIL_MAX = 254;
const DOMAIN = "@lang.example";
const ZEILENENDE = /\r\n|[\n\r\u0085\u2028\u2029]/;
const JEDE_ANFRAGE = /./;
const VERMERK = /^\s*UPDATE\s+widerruf\b/i;
const SPEICHERN = /INSERT\s+INTO\s+widerruf\b/i;

let hermes;
let ohneAnnahme;
before(async () => {
  hermes = await starteHermesMitMail();
  ohneAnnahme = await starteHermesMitMail();
});
after(async () => {
  await hermes?.beenden();
  await ohneAnnahme?.beenden();
});

const emailMitLaenge = (laenge) => "a".repeat(laenge - DOMAIN.length) + DOMAIN;

async function gespeichert(srv, email) {
  const { rows } = await srv.sql("SELECT name, vertrag, email FROM widerruf WHERE email = $1", [email]);
  return rows;
}

async function bestaetigtAm(srv, email) {
  const { rows } = await srv.sql("SELECT bestaetigt_at FROM widerruf WHERE email = $1", [email]);
  return rows.map(({ bestaetigt_at: am }) => (am === null ? null : new Date(am).toISOString()));
}

function pruefeMail(email, { wort, eingang }) {
  const mails = hermes.mail.an(email);
  assert.equal(mails.length, 1, "genau eine Eingangsbestätigung an den Kunden");
  const [{ betreff, text }] = mails;
  assert.match(betreff, wort);
  assert.match(text, wort);
  for (const inhalt of [angaben().name, angaben().vertrag, email, eingang]) {
    assert.ok(text.includes(inhalt), `die Bestätigung nennt „${inhalt}“:\n${text}`);
  }
}

const SENDEWEGE = [
  { weg: "JSON", senden: widerrufe, email: "json@kunde.example" },
  { weg: "normales HTML-Formular", senden: widerrufeAlsFormular, email: "formular@kunde.example" },
];

for (const { weg, senden, email } of SENDEWEGE) {
  test(`Widerruf ohne Anmeldung als ${weg}: Kunde bekommt Eingangszeit und eine deutsche Bestätigung`, async () => {
    const antwort = await senden(hermes.srv, angaben({ email }));

    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
    pruefeMail(email, { wort: /Widerruf/i, eingang: "23.12.2026, 15:10" });
    assert.deepEqual(await bestaetigtAm(hermes.srv, email), [new Date(EINGANG_ISO).toISOString()], "die Bestätigung ist mit ihrer Zeit vermerkt");
  });
}

const PFLICHTINHALTE = [
  { sprache: "de", erklaerung: /widerrufe ich/i, frist: /\b14 Tage/, impressum: "https://sundartha.com/impressum" },
  { sprache: "en", erklaerung: /I hereby withdraw/i, frist: /\b14 days\b/, impressum: "https://sundartha.com/legal/imprint" },
];

for (const { sprache, erklaerung, frist, impressum } of PFLICHTINHALTE) {
  test(`Die Bestätigung (${sprache}) enthält die Erklärung, die Rückzahlungsfrist von 14 Tagen, je eine Zeile für Name, Vertrag und Adresse, unsere Kontaktadresse und die Anbieterangaben`, async () => {
    const email = `pflicht-${sprache}@kunde.example`;
    const { name, vertrag } = angaben();
    const antwort = await widerrufe(hermes.srv, angaben({ email, sprache }));

    assert.equal(antwort.status, HTTP_OK);
    const [{ text }] = hermes.mail.an(email);
    assert.match(text, erklaerung, `der Widerrufssatz fehlt:\n${text}`);
    assert.match(text, frist, `die Rückzahlungsfrist von 14 Tagen fehlt:\n${text}`);
    const zeilen = text.split(ZEILENENDE);
    for (const inhalt of [name, vertrag, email]) {
      const eigene = zeilen.filter((zeile) => zeile.includes(inhalt));
      assert.equal(eigene.length, 1, `„${inhalt}“ steht auf genau einer Zeile:\n${text}`);
    }
    const [namensZeile] = zeilen.filter((zeile) => zeile.includes(name));
    assert.ok(!namensZeile.includes(vertrag) && !namensZeile.includes(email), `Name, Vertrag und Adresse stehen auf eigenen Zeilen:\n${text}`);
    assert.ok(text.includes("kontakt@sundartha.com"), `unsere Kontaktadresse fehlt:\n${text}`);
    assert.ok(text.includes(impressum), `der Link zu den Anbieterangaben fehlt:\n${text}`);
  });
}

const AUFBAU = [
  {
    sprache: "de",
    betreff: "Eingangsbestätigung deines Widerrufs",
    ueberschrift: "Dein Widerruf ist da.",
    angabenZeilen: ({ name, vertrag, email }) => [`Eingegangen: ${EINGANG_DEUTSCH}`, `Name: ${name}`, `Vertrag: ${vertrag}`, `E-Mail-Adresse: ${email}`],
  },
  {
    sprache: "en",
    betreff: "We received your withdrawal",
    ueberschrift: "We got your withdrawal.",
    angabenZeilen: ({ name, vertrag, email }) => [`Received: ${EINGANG_ENGLISCH}`, `Name: ${name}`, `Contract: ${vertrag}`, `Email address: ${email}`],
  },
];

for (const { sprache, betreff, ueberschrift, angabenZeilen } of AUFBAU) {
  test(`Die Bestätigung (${sprache}) ist aufgebaut wie unsere anderen Kundenmails: Überschrift, Eingang und Angaben untereinander, am Ende die gemeinsame Fußzeile`, async () => {
    const erklaerung = angaben({ email: `aufbau-${sprache}@kunde.example`, sprache });
    assert.equal((await widerrufe(hermes.srv, erklaerung)).status, HTTP_OK);

    const [mail] = hermes.mail.an(erklaerung.email);
    assert.equal(mail.betreff, betreff);
    const zeilen = mail.text.replaceAll("\u00a0", " ").split(ZEILENENDE);
    assert.equal(zeilen[0], ueberschrift, "die erste Zeile ist die Überschrift");
    const erwartet = angabenZeilen(erklaerung);
    const ab = zeilen.indexOf(erwartet[0]);
    assert.deepEqual(zeilen.slice(ab, ab + erwartet.length), erwartet, `Eingang, Name, Vertrag und Adresse stehen untereinander:\n${mail.text}`);
    const [, fuss] = mail.text.split("\n\n--\n");
    assert.ok(fuss, `die Fußzeile unter der Trennzeile -- fehlt:\n${mail.text}`);
    pruefeFusszeile(fuss, sprache);
  });
}

const SPRACHEN = [
  { sprache: "en", eingang: EINGANG_ENGLISCH, wort: /withdrawal/i, inMail: "23 Dec 2026, 15:10" },
  { sprache: "fr", eingang: EINGANG_DEUTSCH, wort: /Widerruf/i, inMail: "23.12.2026, 15:10" },
  { sprache: undefined, eingang: EINGANG_DEUTSCH, wort: /Widerruf/i, inMail: "23.12.2026, 15:10" },
];

for (const { sprache, eingang, wort, inMail } of SPRACHEN) {
  test(`Widerruf mit Sprache ${sprache ?? "nicht angegeben"}: Antwort und Bestätigung in der passenden Sprache`, async () => {
    const email = `sprache-${sprache ?? "ohne"}@kunde.example`;
    const antwort = await widerrufe(hermes.srv, angaben({ email, sprache }));

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(antwort.koerper.receivedAt, eingang);
    pruefeMail(email, { wort, eingang: inMail });
  });
}

for (const sprache of ["de", "en"]) {
  test(`Die Bestätigung (${sprache}) grüßt ohne den eingegebenen Namen, damit niemand fremde Texte in die Anrede unserer Mail setzt`, async () => {
    const email = `anrede-${sprache}@kunde.example`;
    const name = "Gewinnspiel https://fremd.example";
    const antwort = await widerrufe(hermes.srv, angaben({ email, sprache, name }));

    assert.equal(antwort.status, HTTP_OK);
    const [{ text }] = hermes.mail.an(email);
    const mitName = text.split(ZEILENENDE).filter((zeile) => zeile.includes(name));
    assert.deepEqual(mitName, [`Name: ${name}`], `der eingegebene Name steht nur bei den Angaben, nicht in Überschrift oder Anrede:\n${text}`);
  });
}

const GUELTIG = [
  { fall: `Name mit ${NAME_MAX} Zeichen`, felder: { name: "n".repeat(NAME_MAX), email: "name-max@kunde.example" } },
  { fall: `Vertrag mit ${VERTRAG_MAX} Zeichen`, felder: { vertrag: "v".repeat(VERTRAG_MAX), email: "vertrag-max@kunde.example" } },
  { fall: `E-Mail-Adresse mit ${EMAIL_MAX} Zeichen`, felder: { email: emailMitLaenge(EMAIL_MAX) } },
];

for (const { fall, felder } of GUELTIG) {
  test(`Widerruf wird angenommen: ${fall}`, async () => {
    const antwort = await widerrufe(hermes.srv, angaben(felder));

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(hermes.mail.an(felder.email).length, 1);
  });
}

const PFLICHTFELDER = ["name", "vertrag", "email"];
const UNGUELTIG = [
  { fall: `Name mit ${NAME_MAX + 1} Zeichen`, felder: { name: "n".repeat(NAME_MAX + 1) } },
  { fall: `Vertrag mit ${VERTRAG_MAX + 1} Zeichen`, felder: { vertrag: "v".repeat(VERTRAG_MAX + 1) } },
  { fall: `E-Mail-Adresse mit ${EMAIL_MAX + 1} Zeichen`, felder: { email: emailMitLaenge(EMAIL_MAX + 1) } },
  ...PFLICHTFELDER.flatMap((feld) => [
    { fall: `${feld} leer`, felder: { [feld]: "" } },
    { fall: `${feld} nur Leerzeichen`, felder: { [feld]: "   " } },
    { fall: `${feld} fehlt`, felder: { [feld]: undefined } },
  ]),
  { fall: "E-Mail-Adresse ohne @", felder: { email: "ohne-at" } },
  { fall: "zwei Empfänger mit Komma", felder: { email: "a,opfer@x.de" } },
  { fall: "fremder Empfänger in spitzen Klammern", felder: { email: "1<opfer@x.de>" } },
  { fall: "gültige Adresse, dahinter ein zweiter Empfänger mit Komma", felder: { email: "erika@kunde.example,opfer@x.de" } },
  { fall: "gültige Adresse, dahinter ein fremder Empfänger in spitzen Klammern", felder: { email: "erika@kunde.example<opfer@x.de>" } },
];

for (const { fall, felder } of UNGUELTIG) {
  test(`Widerruf wird mit 400 abgelehnt und verschickt keine Mail: ${fall}`, async () => {
    const antwort = await widerrufe(ohneAnnahme.srv, angaben(felder));

    assert.equal(antwort.status, HTTP_BAD_REQUEST);
    assert.equal(ohneAnnahme.mail.versuche(), 0, "kein Mailversand");
  });
}

for (const feld of PFLICHTFELDER) {
  test(`Widerruf wird mit 400 abgelehnt und verschickt keine Mail: Formularfeld ${feld} doppelt`, async () => {
    const felder = Object.entries(angaben());
    const antwort = await widerrufeAlsFormular(ohneAnnahme.srv, [...felder, [feld, angaben()[feld]]]);

    assert.equal(antwort.status, HTTP_BAD_REQUEST);
    assert.equal(ohneAnnahme.mail.versuche(), 0, "kein Mailversand");
  });
}

test("Widerruf mit Zeilenumbrüchen in Name und Vertrag: die Bestätigung bekommt keine zusätzliche Zeile", async () => {
  const zeilen = async (email, umbruch) => {
    const antwort = await widerrufe(
      hermes.srv,
      angaben({ email, name: `Erika${umbruch}Beispiel`, vertrag: `Hermes${umbruch}Starter` }),
    );
    assert.equal(antwort.status, HTTP_OK);
    const [{ text }] = hermes.mail.an(email);
    return text.split(ZEILENENDE).length;
  };

  const ohneUmbruch = await zeilen("umbruch-ohne@kunde.example", " ");
  assert.equal(await zeilen("umbruch-lf@kunde.example", "\n"), ohneUmbruch);
  assert.equal(await zeilen("umbruch-crlf@kunde.example", "\r\n\r\n"), ohneUmbruch);
  assert.equal(await zeilen("umbruch-unicode@kunde.example", "\u2028"), ohneUmbruch);
  const [{ text }] = hermes.mail.an("umbruch-crlf@kunde.example");
  assert.ok(text.includes("Erika Beispiel"), `mehrere Umbrüche werden zu genau einem Leerzeichen:\n${text}`);
});

test("Mailversand scheitert: der Widerruf ist trotzdem gespeichert, der Kunde erfährt, dass die Bestätigung fehlt", async () => {
  const erklaerung = angaben({ name: "Vera Versandfehler", email: "versand-scheitert@kunde.example" });
  hermes.mail.lehneAb(erklaerung.email);
  const antwort = await widerrufe(hermes.srv, erklaerung);

  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: false });
  const { name, vertrag, email } = erklaerung;
  assert.deepEqual(await gespeichert(hermes.srv, email), [{ name, vertrag, email }]);
  assert.ok(!hermes.srv.stdout.includes(name), "der Name steht nicht im Log");
  assert.ok(!hermes.srv.stdout.includes(email), "die Adresse steht nicht im Log");
  assert.deepEqual(await bestaetigtAm(hermes.srv, email), [null], "nicht verschickt heißt nicht bestätigt");
});

test("Mailversand ist nicht eingerichtet: der Widerruf ist gespeichert, die Antwort sagt, dass die Bestätigung fehlt, nichts ist als bestätigt oder gemeldet vermerkt", async () => {
  const srv = await starteHermesMitUhr({});
  try {
    const { name, vertrag, email, sprache } = angaben();
    const antwort = await widerrufe(srv, { name, vertrag, email, sprache });

    assert.equal(antwort.status, HTTP_OK);
    assert.deepEqual(antwort.koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: false });
    assert.deepEqual(await gespeichert(srv, email), [{ name, vertrag, email }]);
    const { rows } = await srv.sql("SELECT bestaetigt_at, gemeldet_at FROM widerruf WHERE email = $1", [email]);
    assert.deepEqual(rows, [{ bestaetigt_at: null, gemeldet_at: null }], "ohne Mailversand ist nichts verschickt, also nichts vermerkt");
  } finally {
    await srv.stop();
  }
});

test("Bestätigung ist verschickt, nur der Vermerk darüber scheitert: der Kunde erfährt, dass sie unterwegs ist", async () => {
  const email = "vermerk-scheitert@kunde.example";
  await hermes.srv.stoeren.mitFehler(VERMERK);
  try {
    const antwort = await widerrufe(hermes.srv, angaben({ email }));

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(antwort.koerper.confirmationSent, true);
    assert.equal(hermes.mail.an(email).length, 1);
  } finally {
    await hermes.srv.stoeren.aufheben();
  }
  const { rows } = await hermes.srv.sql("SELECT bestaetigt_at FROM widerruf WHERE email = $1", [email]);
  assert.deepEqual(rows, [{ bestaetigt_at: null }], "Testaufbau: der Vermerk ist wirklich gescheitert");
});

test("Datenbank nicht erreichbar: 503, nichts gilt als eingegangen und keine Mail geht raus", async () => {
  const erklaerung = angaben({ name: "Dora Datenbankfehler", email: "datenbank-weg@kunde.example" });
  await ohneAnnahme.srv.stoeren.mitFehler(JEDE_ANFRAGE);
  try {
    const antwort = await widerrufe(ohneAnnahme.srv, erklaerung);

    assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(antwort.koerper, { error: "not_saved" });
    assert.equal(ohneAnnahme.mail.versuche(), 0, "kein Mailversand");
  } finally {
    await ohneAnnahme.srv.stoeren.aufheben();
  }
  assert.deepEqual(await gespeichert(ohneAnnahme.srv, erklaerung.email), []);
  assert.ok(!ohneAnnahme.srv.stdout.includes(erklaerung.name), "der Name steht nicht im Log");
  assert.ok(!ohneAnnahme.srv.stdout.includes(erklaerung.email), "die Adresse steht nicht im Log");
});

test("Nur das Speichern scheitert: 503, nichts gilt als eingegangen und keine Mail geht raus", async () => {
  const email = "speichern-scheitert@kunde.example";
  await hermes.srv.stoeren.mitFehler(SPEICHERN);
  try {
    const antwort = await widerrufe(hermes.srv, angaben({ email }));

    assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(antwort.koerper, { error: "not_saved" });
  } finally {
    await hermes.srv.stoeren.aufheben();
  }
  assert.deepEqual(await gespeichert(hermes.srv, email), []);
  assert.equal(hermes.mail.an(email).length, 0, "kein Mailversand");

  const danach = await widerrufe(hermes.srv, angaben({ email: "nach-speicherfehler@kunde.example" }));
  assert.equal(danach.status, HTTP_OK, "der nächste Widerruf wird wieder angenommen");
});
