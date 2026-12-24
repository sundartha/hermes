import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  gehtEin,
  macheRueckgaengig,
  macheRueckgaengigAlsFormular,
  neuerAnschluss,
  RUECKGAENGIG_PFAD,
  rueckgaengigMails,
  starteHermesMitMail,
  UNSERE_ADRESSE,
  warteAufMail,
} from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 30_000 };
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const EINGANG = "23.12.2026, 15:10";
const FREMDE_UUID = "11111111-2222-4333-8444-555555555555";
const KEIN_EINDEUTIGES_KONTO = /kein eindeutiges Konto/i;

const RUECKGAENGIG = {
  de: { status: "undone", message: "Der Widerruf ist rückgängig gemacht." },
  en: { status: "undone", message: "The withdrawal has been undone." },
};
const SCHON_BEENDET = {
  de: { error: "already_ended", message: "Das Abo ist bereits beendet. Du kannst jederzeit neu abschließen." },
  en: { error: "already_ended", message: "The subscription has already ended. You can subscribe again at any time." },
};

const mandant = (name) => ({ id: `t_rueck_${name}`, abo: `sub_rueck_${name}`, kunde: `cus_rueck_${name}` });
const KUNDE = mandant("kunde");
const ENDET_DE = mandant("endet_de");
const ENDET_EN = mandant("endet_en");
const ENDET_DANACH = mandant("endet_danach");
const DOPPELT_A = mandant("doppelt_a");
const DOPPELT_B = mandant("doppelt_b");
const MANDANTEN = [KUNDE, ENDET_DE, ENDET_EN, ENDET_DANACH, DOPPELT_A, DOPPELT_B];
const LOGINS = [
  { email: "kunde@rueck.example", id: KUNDE.id },
  { email: "datenbankfehler@rueck.example", id: KUNDE.id },
  { email: "endet-de@rueck.example", id: ENDET_DE.id },
  { email: "endet-en@rueck.example", id: ENDET_EN.id },
  { email: "endet-danach@rueck.example", id: ENDET_DANACH.id },
  { email: "doppelt@rueck.example", id: DOPPELT_A.id },
  { email: "doppelt@rueck.example", id: DOPPELT_B.id },
];
const BESTAND = [
  ...MANDANTEN.map(({ id, abo, kunde }) => ({
    text: `INSERT INTO tenant (id, status, stripe_customer_id, stripe_subscription_id, stripe_plan_slug, abo_zustand)
      VALUES ($1, 'active', $2, $3, 'starter', 'aktiv')`,
    werte: [id, kunde, abo],
  })),
  ...LOGINS.map(({ email, id }, nummer) => ({
    text: "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)",
    werte: [`rueck-login-${nummer}`, email, id],
  })),
];

let hermes;
before(async () => {
  hermes = await starteHermesMitMail({ vorStart: BESTAND });
});
after(() => hermes?.beenden());

const setzeAbo = ({ id }, zustand) => hermes.srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [id, zustand]);

async function mailRueckgaengig(t, nummer) {
  await warteAufMail(hermes, t, {
    bedingung: () => rueckgaengigMails(hermes.mail, nummer).length > 0,
    fehlt: `${UNSERE_ADRESSE} bekommt keine Mail, dass Widerruf ${nummer} rückgängig gemacht ist`,
  });
  return rueckgaengigMails(hermes.mail, nummer)[0];
}

const DATENBANKFEHLER_GEMELDET = /nicht gespeichert: Error\n/;
const fehlerzeile = (schritt, nummer) => new RegExp(`^\\[widerruf\\] ${schritt} fehlgeschlagen id=${nummer}: `, "m");

const logSeit = (ab) => hermes.srv.stdout.slice(ab);
const warteAufLog = (t, ab, zeile) =>
  warteAufMail(hermes, t, { bedingung: () => zeile.test(logSeit(ab)), fehlt: `im Log fehlt die Zeile ${zeile}` });

let abgewartet = 0;
async function pruefeAnzahlMails(t, nummer, anzahl) {
  abgewartet += 1;
  const spaeterer = await gehtEin(hermes, t, { email: `spaeterer-${abgewartet}@rueck.example` });
  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel: spaeterer.schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, spaeterer.nummer);
  assert.equal(rueckgaengigMails(hermes.mail, nummer).length, anzahl, `Mails an uns, dass Widerruf ${nummer} rückgängig gemacht ist`);
}

const HINWEISE = [
  { sprache: "de", satz: "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.", knopf: "Widerruf rückgängig machen", nichtAbgeschickt: /nicht abgeschickt/gi, zuViel: /\b(beendet|gekündigt|geprüft|wirksam)\b/i },
  { sprache: "en", satz: "You did not send this? Then undo the withdrawal here.", knopf: "Undo withdrawal", nichtAbgeschickt: /did not send/gi, zuViel: /\b(ended|cancell?ed|terminated|verified|reviewed)\b/i },
];

for (const { sprache, satz, knopf, nichtAbgeschickt, zuViel } of HINWEISE) {
  test(`Die Eingangsbestätigung (${sprache}) bietet genau einen Weg zum Rückgängigmachen: den Satz und direkt darunter den beschrifteten Link`, ZEITGRENZE, async (t) => {
    const email = `hinweis-${sprache}@rueck.example`;
    const { schluessel } = await gehtEin(hermes, t, { email, sprache });

    const [{ text }] = hermes.mail.an(email);
    const zeilen = text.split("\n").filter(Boolean);
    assert.ok(zeilen.includes(satz), `der Satz fehlt:\n${text}`);
    const ab = zeilen.indexOf(satz) + 1;
    assert.deepEqual(zeilen.slice(ab, ab + 2), [`${knopf}:`, `https://sundartha.com/widerruf/rueckgaengig#schluessel=${schluessel}`]);
    assert.equal(text.match(nichtAbgeschickt).length, 1, `kein zweiter Weg für jemanden, der nichts abgeschickt hat:\n${text}`);
    assert.doesNotMatch(text, zuViel, "die Mail bestätigt nur den Eingang");
  });
}

const SENDEWEGE = [
  { weg: "JSON, Widerruf auf Deutsch", senden: macheRueckgaengig, sprache: "de" },
  { weg: "HTML-Formular, Widerruf auf Englisch", senden: macheRueckgaengigAlsFormular, sprache: "en" },
];

for (const { weg, senden, sprache } of SENDEWEGE) {
  test(`Der Schlüssel aus der Mail macht den Widerruf ohne Anmeldung rückgängig (${weg}), und wir bekommen eine Mail mit allen Angaben`, ZEITGRENZE, async (t) => {
    const { name, vertrag, email, nummer, schluessel, meldung } = await gehtEin(hermes, t, { email: "kunde@rueck.example", sprache });

    const { status, koerper } = await senden(hermes.srv, { schluessel });
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, RUECKGAENGIG[sprache]);

    const { text } = await mailRueckgaengig(t, nummer);
    for (const inhalt of [name, vertrag, email, EINGANG, KUNDE.id, KUNDE.abo]) assert.ok(text.includes(inhalt), `unsere Mail nennt „${inhalt}“:\n${text}`);
    assert.match(text, new RegExp(`\\bnur für Widerruf ${nummer}\\b`), "unsere Mail sagt, für welchen Widerruf sie gilt");
    assert.match(text, /andere[^\n]*Widerrufe[^\n]*bestehen/i, "unsere Mail sagt, dass andere Widerrufe derselben Adresse bestehen bleiben");
    const [, uuid] = schluessel.split(".");
    for (const an of [meldung.text, text]) assert.ok(!an.includes(uuid), `der Schlüssel steht nicht in unserer Mail:\n${an}`);
    await pruefeAnzahlMails(t, nummer, 1);
  });
}

test("Zwei Widerrufe derselben Adresse: jeder hat einen eigenen Schlüssel und wird einzeln rückgängig gemacht", ZEITGRENZE, async (t) => {
  const email = "zweimal@rueck.example";
  const erster = await gehtEin(hermes, t, { email });
  const zweiter = await gehtEin(hermes, t, { email });
  const uuidVon = ({ schluessel }) => schluessel.split(".")[1];
  assert.notEqual(uuidVon(erster), uuidVon(zweiter));

  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel: erster.schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, erster.nummer);
  await pruefeAnzahlMails(t, zweiter.nummer, 0);

  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel: zweiter.schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, zweiter.nummer);
});

test("Den Link nur abzurufen, wie es Mailprogramme von selbst tun, macht nichts rückgängig", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "abruf@rueck.example" });
  const abruf = await abrufMitFrist(`${hermes.srv.localUrl}${RUECKGAENGIG_PFAD}?${new URLSearchParams({ schluessel })}`, {
    headers: { "x-forwarded-for": neuerAnschluss() },
  });
  await abruf.text();
  await pruefeAnzahlMails(t, nummer, 0);

  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, nummer);
});

const BEENDET = [
  { sprache: "de", email: "endet-de@rueck.example", konto: ENDET_DE },
  { sprache: "en", email: "endet-en@rueck.example", konto: ENDET_EN },
];

for (const { sprache, email, konto } of BEENDET) {
  test(`Das Abo ist schon beendet (${sprache}): 409 mit dem Hinweis auf einen neuen Abschluss, und nichts ist vermerkt`, ZEITGRENZE, async (t) => {
    const { nummer, schluessel } = await gehtEin(hermes, t, { email, sprache });
    await setzeAbo(konto, "beendet");
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(status, HTTP_CONFLICT);
    assert.deepEqual(koerper, SCHON_BEENDET[sprache]);
    await pruefeAnzahlMails(t, nummer, 0);

    await setzeAbo(konto, "aktiv");
    const danach = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(danach.status, HTTP_OK, "läuft das Abo wieder, gilt derselbe Schlüssel");
    await mailRueckgaengig(t, nummer);
  });
}

test("Ein zweiter Klick bekommt dieselbe Antwort und löst keine zweite Mail aus, auch wenn das Abo inzwischen beendet ist", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "endet-danach@rueck.example" });
  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, nummer);

  for (const zustand of ["aktiv", "beendet"]) {
    await setzeAbo(ENDET_DANACH, zustand);
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(status, HTTP_OK, `zweiter Klick, Abo ${zustand}`);
    assert.deepEqual(koerper, RUECKGAENGIG.de);
  }
  await pruefeAnzahlMails(t, nummer, 1);
});

const NICHT_EINDEUTIG = [
  { fall: "kein Konto", email: "unbekannt@rueck.example" },
  { fall: "Konten bei zwei Mandanten", email: "doppelt@rueck.example" },
];

for (const { fall, email } of NICHT_EINDEUTIG) {
  test(`Ohne eindeutiges Konto (${fall}) gilt das Rückgängigmachen trotzdem, und unsere Mail nennt keine Kennung`, ZEITGRENZE, async (t) => {
    const { name, vertrag, nummer, schluessel } = await gehtEin(hermes, t, { email });
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, RUECKGAENGIG.de);

    const { text } = await mailRueckgaengig(t, nummer);
    for (const inhalt of [name, vertrag, email, EINGANG]) assert.ok(text.includes(inhalt), `unsere Mail nennt „${inhalt}“:\n${text}`);
    assert.match(text, KEIN_EINDEUTIGES_KONTO);
    assert.doesNotMatch(text, /nachfragen/i, "beim Absender ist nichts mehr nachzufragen");
    for (const { id, abo } of MANDANTEN) assert.ok(!text.includes(id) && !text.includes(abo), `unsere Mail nennt keine Kennung:\n${text}`);
  });
}

test("Ein falscher Schlüssel ergibt 404 und macht nichts rückgängig, der richtige gilt weiter", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "falsch@rueck.example" });
  const anderer = await gehtEin(hermes, t, { email: "falsch-anderer@rueck.example" });
  const [, uuid] = schluessel.split(".");
  const falsche = [
    { fall: "richtige Nummer, falsche UUID", wert: `${nummer}.${FREMDE_UUID}` },
    { fall: "richtige Nummer, UUID eines anderen Widerrufs", wert: `${nummer}.${anderer.schluessel.split(".")[1]}` },
    { fall: "unbekannte Nummer", wert: `999999.${uuid}` },
    { fall: "Nummer zu groß für die Datenbank", wert: `99999999999999999999.${uuid}` },
    { fall: "nur die UUID", wert: uuid },
    { fall: "beliebiger Text", wert: "' OR 1=1 --" },
    { fall: "null statt UUID", wert: `${nummer}.null` },
    { fall: "ein Zeichen vor dem richtigen Schlüssel", wert: `x${schluessel}` },
    { fall: "ein Zeichen nach dem richtigen Schlüssel", wert: `${schluessel}x` },
  ];
  for (const { fall, wert } of falsche) {
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel: wert });
    assert.equal(status, HTTP_NOT_FOUND, fall);
    assert.deepEqual(koerper, { error: "not_found" }, fall);
  }
  await pruefeAnzahlMails(t, nummer, 0);

  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_OK);
  await mailRueckgaengig(t, nummer);
});

test("Ein Schlüssel in falscher Form ergibt 404, auch wenn die Datenbank nicht erreichbar ist", ZEITGRENZE, async () => {
  await hermes.srv.stoeren.mitFehler(/./);
  try {
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel: "beliebiger Text" });
    assert.equal(status, HTTP_NOT_FOUND);
    assert.deepEqual(koerper, { error: "not_found" });
  } finally {
    await hermes.srv.stoeren.aufheben();
  }
});

test("Zu einem Widerruf ohne Schlüssel in der Datenbank passt kein Schlüssel, auch nicht „null“", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "ohne-schluessel@rueck.example" });
  await hermes.srv.sql("UPDATE widerruf SET rueckgaengig_schluessel = NULL WHERE id = $1", [nummer]);
  for (const wert of [`${nummer}.null`, schluessel]) {
    assert.equal((await macheRueckgaengig(hermes.srv, { schluessel: wert })).status, HTTP_NOT_FOUND, wert);
  }
});

const OHNE_SCHLUESSEL = [
  { fall: "Feld fehlt", senden: () => macheRueckgaengig(hermes.srv, {}) },
  { fall: "Feld leer", senden: () => macheRueckgaengig(hermes.srv, { schluessel: "" }) },
  {
    fall: "Formularfeld doppelt",
    senden: () => macheRueckgaengigAlsFormular(hermes.srv, [["schluessel", `1.${FREMDE_UUID}`], ["schluessel", `1.${FREMDE_UUID}`]]),
  },
];

for (const { fall, senden } of OHNE_SCHLUESSEL) {
  test(`Rückgängigmachen ohne brauchbare Angabe ergibt 400: ${fall}`, async () => {
    const { status, koerper } = await senden();
    assert.equal(status, HTTP_BAD_REQUEST);
    assert.deepEqual(koerper, { error: "invalid_body" });
  });
}

test("Eine Anfrage ohne brauchbare Angabe meldet im Log keinen Speicherfehler, ein echter Datenbankfehler danach genau einen", ZEITGRENZE, async (t) => {
  const { schluessel } = await gehtEin(hermes, t, { email: "fehlalarm@rueck.example" });
  const vorher = hermes.srv.stdout.length;
  assert.equal((await macheRueckgaengig(hermes.srv, {})).status, HTTP_BAD_REQUEST);

  await hermes.srv.stoeren.mitFehler(/./);
  try {
    assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_SERVICE_UNAVAILABLE);
    await warteAufLog(t, vorher, DATENBANKFEHLER_GEMELDET);
  } finally {
    await hermes.srv.stoeren.aufheben();
  }
  const gemeldet = logSeit(vorher).match(/^.*nicht gespeichert.*$/gm);
  assert.equal(gemeldet.length, 1, `nur der Datenbankfehler steht im Log:\n${gemeldet.join("\n")}`);
});

const DATENBANKFEHLER = [
  { fall: "gar nicht erreichbar", muster: /./ },
  { fall: "nur die Suche nach dem Konto scheitert", muster: /\baccount\b/ },
  { fall: "nur das Lesen des Abos scheitert", muster: /\bFROM tenant\b/ },
  { fall: "nur das Vermerken scheitert", muster: /^\s*UPDATE\s+widerruf\b/ },
];

for (const [stelle, { fall, muster }] of DATENBANKFEHLER.entries()) {
  test(`Datenbankfehler beim Rückgängigmachen (${fall}): 503, nichts gilt als rückgängig gemacht, danach geht es mit demselben Schlüssel`, ZEITGRENZE, async (t) => {
    const { name, email, nummer, schluessel } = await gehtEin(hermes, t, { email: "datenbankfehler@rueck.example", name: `Dora Datenbankfehler ${stelle}` });
    await hermes.srv.stoeren.mitFehler(muster);
    try {
      const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
      assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
      assert.deepEqual(koerper, { error: "not_saved" });
    } finally {
      await hermes.srv.stoeren.aufheben();
    }
    await pruefeAnzahlMails(t, nummer, 0);

    const danach = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(danach.status, HTTP_OK);
    await mailRueckgaengig(t, nummer);
    pruefeNichtImLog([name, email, schluessel.split(".")[1]]);
  });
}

function pruefeNichtImLog(angaben) {
  for (const angabe of angaben) assert.ok(!hermes.srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
}

test("Die Mail an uns scheitert: der Kunde bekommt trotzdem 200, das Log nennt Schritt und Widerruf, und weder Schlüssel noch seine Daten stehen im Log", ZEITGRENZE, async (t) => {
  const { mail, srv } = hermes;
  const { name, email, nummer, schluessel } = await gehtEin(hermes, t, { email: "mail-scheitert@rueck.example", name: "Mona Meldungsfehler" });
  const vorher = mail.versuche(UNSERE_ADRESSE);
  const logVorher = srv.stdout.length;
  const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
  try {
    const { status, koerper } = await macheRueckgaengig(srv, { schluessel });
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, RUECKGAENGIG.de);
    await warteAufMail(hermes, t, { bedingung: () => mail.versuche(UNSERE_ADRESSE) > vorher, fehlt: `kein Versuch, ${UNSERE_ADRESSE} zu benachrichtigen` });
    await warteAufLog(t, logVorher, fehlerzeile("Meldung zum Rueckgaengigmachen", nummer));
  } finally {
    wiederAnnehmen();
  }
  const danach = await gehtEin(hermes, t, { email: "nach-mailfehler@rueck.example" });
  assert.equal((await macheRueckgaengig(srv, { schluessel: danach.schluessel })).status, HTTP_OK, "Hermes arbeitet weiter");
  await mailRueckgaengig(t, danach.nummer);
  pruefeNichtImLog([name, email, schluessel.split(".")[1]]);
});

test("Die Mail an uns kommt an, aber ihr Vermerk scheitert: der Kunde bekommt 200, und das Log nennt Schritt und Widerruf", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "vermerk-scheitert@rueck.example" });
  const vorher = hermes.srv.stdout.length;
  await hermes.srv.stoeren.mitFehler(/\bSET rueckgaengig_gemeldet_at\b/);
  try {
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, RUECKGAENGIG.de);
    await mailRueckgaengig(t, nummer);
    await warteAufLog(t, vorher, fehlerzeile("Vermerk zur Meldung zum Rueckgaengigmachen", nummer));
  } finally {
    await hermes.srv.stoeren.aufheben();
  }
});

test("Der Kunde bekommt seine Antwort, während der Versand der Mail an uns noch hängt", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(hermes, t, { email: "mail-haengt@rueck.example" });
  const weiter = hermes.mail.halteAn(UNSERE_ADRESSE);
  try {
    const { status, koerper } = await macheRueckgaengig(hermes.srv, { schluessel });
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, RUECKGAENGIG.de);
    assert.equal(rueckgaengigMails(hermes.mail, nummer).length, 0, "Testaufbau: der Versand hängt noch");
  } finally {
    weiter();
  }
  await mailRueckgaengig(t, nummer);
});
