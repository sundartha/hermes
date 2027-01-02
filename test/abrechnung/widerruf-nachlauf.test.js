import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import express from "express";

import { installGlobalMiddleware } from "../../src/app.ts";
import { config } from "../../src/config.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.ts";
import { BREVO_ADRESSE, starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { BREVO_ABO_MESSUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";
import { angaben, betreffRueckgaengig, EINGANG_ISO, macheRueckgaengig, pruefeKnopf, rueckgaengigMails, schluesselAus, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const SEKUNDE_MS = 1000;
const MINUTE_MS = 60 * SEKUNDE_MS;
const TAG_MS = 24 * 60 * MINUTE_MS;
const NACHSENDEN_MS = 14 * TAG_MS;
const UNSERE_ADRESSE = "kontakt@sundartha.com";
const KUNDE = "nachlauf@kunde.example";
const BESTAETIGUNG_FEHLT = /Eingangsbestätigung[^\n]*\bnicht\b/i;

const stelleUhr = (zeitpunkt) => {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
};

const nachEingang = (ms) => stelleUhr(new Date(Date.parse(EINGANG_ISO) + ms).toISOString());

function beobachtet(runner, aenderungen) {
  return {
    ...runner,
    withClient: async (arbeit) => {
      try {
        return await runner.withClient(arbeit);
      } finally {
        aenderungen.emit("aenderung", "datenbank");
      }
    },
  };
}

async function starteHermes(t) {
  const { store, db, runner } = await makePgTestStore();
  const aenderungen = new EventEmitter();
  const app = express();
  app.set("trust proxy", 1);
  installGlobalMiddleware({ app, config });
  const laeufe = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: {
      ...webLoginBasisKonfiguration("https://api.workos.test"),
      mail: { smtpHost: "", brevoApiBase: BREVO_ADRESSE, brevoApiKey: BREVO_ABO_MESSUNG_SCHLUESSEL, mailFrom: "hermes@widerruf-nachlauf.invalid" },
    },
    store,
    audit: () => {},
    provision: async () => ({}),
    createPortalRunner: () => beobachtet(runner, aenderungen),
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  await zeitplaeneAnmelden();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((zu) => server.close(zu)));
  return { srv: { localUrl: `http://127.0.0.1:${server.address().port}` }, db, aenderungen, laeufe };
}

stelleUhr(EINGANG_ISO);
const { srv, db, aenderungen, laeufe } = await starteHermes(dateiKontext());

async function ohneWiderrufe(t) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  stelleUhr(EINGANG_ISO);
  await db.query("DELETE FROM widerruf");
  const mail = await starteMailAttrappe();
  t.after(() => mail.schliessen());
  t.mock.method(globalThis, "fetch", mail.fetchMitUmleitung(globalThis.fetch));

  const bis = (bedingung) => warteBis(t, { quellen: [mail.ereignisse, aenderungen] }, bedingung);
  const gespeichert = async () => (await db.query("SELECT email FROM widerruf ORDER BY eingegangen_at")).rows.map(({ email }) => email);
  return {
    mail,
    gespeichert,
    bis,
    absenden: (abweichend) => widerrufe(srv, angaben({ email: KUNDE, ...abweichend })),
    meldungVermerkt: (email = KUNDE) =>
      bis(async () => (await db.query("SELECT 1 FROM widerruf WHERE email = $1 AND gemeldet_at IS NOT NULL", [email])).rows.length > 0),
    rueckgaengig: (schluessel) => macheRueckgaengig(srv, { schluessel }),
    rueckgaengigVermerkt: () => bis(async () => (await db.query("SELECT 1 FROM widerruf WHERE rueckgaengig_gemeldet_at IS NOT NULL")).rows.length > 0),
    sql: (text) => db.query(text),
    nachlauf: () => {
      const lauf = laeufe.get("widerruf");
      assert.ok(lauf, `kein Zeitplan „widerruf“ angemeldet, Widerrufe werden weder nachgesendet noch gelöscht (angemeldet: ${[...laeufe.keys()].join(", ")})`);
      return lauf();
    },
  };
}

const AUSFAELLE = [
  { fall: "keine Mail", abgelehnt: [] },
  { fall: "nur die Bestätigung an den Kunden", abgelehnt: [KUNDE] },
  { fall: "nur die Meldung an uns", abgelehnt: [UNSERE_ADRESSE] },
  { fall: "beide Mails", abgelehnt: [KUNDE, UNSERE_ADRESSE] },
];

for (const { fall, abgelehnt } of AUSFAELLE) {
  test(`Beim Eingang gescheitert: ${fall}. Ab 10 Minuten später holt der Nachlauf genau das nach, und jede Mail kommt einmal an`, ZEITGRENZE, async (t) => {
    const { mail, absenden, bis, meldungVermerkt, nachlauf } = await ohneWiderrufe(t);
    const wiederAnnehmen = abgelehnt.map((adresse) => mail.lehneAb(adresse));
    const { status, koerper } = await absenden();
    assert.equal(status, HTTP_OK);
    assert.equal(koerper.confirmationSent, !abgelehnt.includes(KUNDE));
    await (abgelehnt.includes(UNSERE_ADRESSE) ? bis(() => mail.versuche(UNSERE_ADRESSE) > 0) : meldungVermerkt());
    for (const annehmen of wiederAnnehmen) annehmen();

    nachEingang(9 * MINUTE_MS);
    await nachlauf();
    for (const adresse of [KUNDE, UNSERE_ADRESSE]) {
      assert.equal(mail.versuche(adresse), 1, `vor Ablauf von 10 Minuten kein neuer Versuch an ${adresse}`);
    }

    for (const minuten of [10, 25, 40]) {
      nachEingang(minuten * MINUTE_MS);
      await nachlauf();
      for (const adresse of [KUNDE, UNSERE_ADRESSE]) {
        assert.equal(mail.an(adresse).length, 1, `nach ${minuten} Minuten ist genau eine Mail bei ${adresse} angekommen`);
        assert.equal(mail.versuche(adresse), abgelehnt.includes(adresse) ? 2 : 1, `Versuche an ${adresse} nach ${minuten} Minuten`);
      }
    }
  });
}

const SPRACHEN = [
  { sprache: "de", zeitpunkt: "23.12.2026, 15:10 Uhr (deutsche Zeit)" },
  { sprache: "en", zeitpunkt: "23 Dec 2026, 15:10 (German time)" },
];

for (const { sprache, zeitpunkt } of SPRACHEN) {
  test(`Zwei Tage später nachgesendete Bestätigung (${sprache}): Sprache, Angaben und Zeitpunkt sind die des Eingangs`, ZEITGRENZE, async (t) => {
    const { mail, absenden, meldungVermerkt, nachlauf } = await ohneWiderrufe(t);
    const wiederAnnehmen = mail.lehneAb(KUNDE);
    assert.equal((await absenden({ sprache })).status, HTTP_OK);
    await meldungVermerkt();
    wiederAnnehmen();

    nachEingang(2 * TAG_MS);
    await nachlauf();
    const [bestaetigung] = mail.an(KUNDE);
    assert.ok(bestaetigung, "die Bestätigung ist nachgesendet");
    const { name, vertrag } = angaben();
    for (const inhalt of [zeitpunkt, name, vertrag, KUNDE]) assert.ok(bestaetigung.text.includes(inhalt), `„${inhalt}“ fehlt:\n${bestaetigung.text}`);
  });
}

const NACHGESENDET = [
  { fall: "die erste Bestätigung ist gescheitert" },
  { fall: "der Widerruf stammt aus der Zeit vor dem Rückgängigmachen und hat noch keinen Schlüssel", vorher: "UPDATE widerruf SET rueckgaengig_schluessel = NULL" },
];

for (const { fall, vorher } of NACHGESENDET) {
  test(`Der Link aus einer nachgesendeten Bestätigung macht den Widerruf rückgängig: ${fall}`, ZEITGRENZE, async (t) => {
    const { mail, absenden, bis, meldungVermerkt, nachlauf, rueckgaengig, sql } = await ohneWiderrufe(t);
    const wiederAnnehmen = mail.lehneAb(KUNDE);
    assert.equal((await absenden()).status, HTTP_OK);
    await meldungVermerkt();
    wiederAnnehmen();
    if (vorher) await sql(vorher);

    nachEingang(10 * MINUTE_MS);
    await nachlauf();
    const [bestaetigung] = mail.an(KUNDE);
    assert.ok(bestaetigung, "die Bestätigung ist nachgesendet");
    const { status, koerper } = await rueckgaengig(schluesselAus(bestaetigung));
    assert.equal(status, HTTP_OK);
    assert.equal(koerper.status, "undone");
    await bis(() => mail.an(UNSERE_ADRESSE).some(({ betreff }) => betreff.includes("rückgängig gemacht")));
  });
}

test("Auch die nachgesendete Bestätigung hat eine HTML-Fassung mit dem Knopf zum Rückgängigmachen", ZEITGRENZE, async (t) => {
  const { mail, absenden, meldungVermerkt, nachlauf } = await ohneWiderrufe(t);
  const wiederAnnehmen = mail.lehneAb(KUNDE);
  assert.equal((await absenden()).status, HTTP_OK);
  await meldungVermerkt();
  wiederAnnehmen();

  nachEingang(10 * MINUTE_MS);
  await nachlauf();
  const [bestaetigung] = mail.an(KUNDE);
  assert.ok(bestaetigung, "die Bestätigung ist nachgesendet");
  pruefeKnopf(bestaetigung, "Widerruf rückgängig machen");
});

test("Die Bestätigung kommt doppelt an, weil der Vermerk über den Versand fehlt: beide Mails enthalten denselben Link, also gelten beide", ZEITGRENZE, async (t) => {
  const { mail, absenden, meldungVermerkt, nachlauf, sql } = await ohneWiderrufe(t);
  assert.equal((await absenden()).status, HTTP_OK);
  await meldungVermerkt();
  await sql("UPDATE widerruf SET bestaetigt_at = NULL");

  nachEingang(10 * MINUTE_MS);
  await nachlauf();
  const schluessel = mail.an(KUNDE).map(schluesselAus);
  assert.equal(schluessel.length, 2, "Testaufbau: die Bestätigung ist zweimal angekommen");
  assert.equal(schluessel[0], schluessel[1]);
});

test("Zwei Tage später nachgesendete Meldung an uns: Eingang und Erstattungsfrist bleiben, die Bestätigung gilt als verschickt", ZEITGRENZE, async (t) => {
  const { mail, absenden, bis, nachlauf } = await ohneWiderrufe(t);
  const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
  assert.equal((await absenden()).status, HTTP_OK);
  await bis(() => mail.versuche(UNSERE_ADRESSE) > 0);
  wiederAnnehmen();

  nachEingang(2 * TAG_MS);
  await nachlauf();
  const [meldung] = mail.an(UNSERE_ADRESSE);
  assert.ok(meldung, "die Meldung ist nachgesendet");
  assert.ok(meldung.betreff.includes("06.01.2027"), `Betreff: ${meldung.betreff}`);
  assert.ok(meldung.text.includes("23.12.2026, 15:10"), meldung.text);
  assert.doesNotMatch(meldung.text, BESTAETIGUNG_FEHLT);
});

test("Der Versand scheitert dauerhaft: jeder Lauf im 15-Minuten-Takt versucht es, 14 Tage lang, dann nicht mehr; der Widerruf bleibt gespeichert", ZEITGRENZE, async (t) => {
  const { mail, absenden, bis, nachlauf, gespeichert } = await ohneWiderrufe(t);
  const wiederAnnehmen = [KUNDE, UNSERE_ADRESSE].map((adresse) => mail.lehneAb(adresse));
  assert.equal((await absenden()).status, HTTP_OK);
  await bis(() => mail.versuche(UNSERE_ADRESSE) > 0);

  const laeufe = [
    { wann: "10 Minuten", ms: 10 * MINUTE_MS, versuche: 2 },
    { wann: "knapp 25 Minuten (Takt mit etwas Schwankung)", ms: 25 * MINUTE_MS - 5 * SEKUNDE_MS, versuche: 3 },
    { wann: "40 Minuten", ms: 40 * MINUTE_MS, versuche: 4 },
    { wann: "14 Tagen weniger 1 Minute", ms: NACHSENDEN_MS - MINUTE_MS, versuche: 5 },
    { wann: "14 Tagen und 15 Minuten", ms: NACHSENDEN_MS + 15 * MINUTE_MS, versuche: 5 },
  ];
  for (const { wann, ms, versuche } of laeufe) {
    nachEingang(ms);
    await nachlauf();
    for (const adresse of [KUNDE, UNSERE_ADRESSE]) assert.equal(mail.versuche(adresse), versuche, `Versuche an ${adresse} nach ${wann}`);
  }

  for (const annehmen of wiederAnnehmen) annehmen();
  nachEingang(NACHSENDEN_MS + 30 * MINUTE_MS);
  await nachlauf();
  assert.equal(mail.an(KUNDE).length, 0, "nach 14 Tagen geht keine Bestätigung mehr raus");
  assert.deepEqual(await gespeichert(), [KUNDE]);
});

test("51 ältere Widerrufe mit unzustellbarer Adresse halten einen neueren nicht auf: er geht im selben Lauf raus", ZEITGRENZE, async (t) => {
  const { mail, absenden, meldungVermerkt, nachlauf } = await ohneWiderrufe(t);
  const unzustellbar = Array.from({ length: 51 }, (_, nummer) => `unzustellbar-${nummer}@kunde.example`);
  for (const email of unzustellbar) {
    mail.lehneAb(email);
    assert.equal((await absenden({ email })).status, HTTP_OK);
    await meldungVermerkt(email);
  }
  nachEingang(5 * MINUTE_MS);
  const wiederAnnehmen = mail.lehneAb(KUNDE);
  assert.equal((await absenden()).status, HTTP_OK);
  await meldungVermerkt();
  wiederAnnehmen();

  nachEingang(20 * MINUTE_MS);
  await nachlauf();
  assert.equal(mail.an(KUNDE).length, 1, "der neuere Widerruf ist bestätigt");
  assert.deepEqual(
    unzustellbar.filter((email) => mail.versuche(email) !== 2),
    [],
    "jede unzustellbare Adresse wird je Lauf genau einmal versucht",
  );
});

const ohneAufVersandZuWarten = (t, lauf) =>
  warteAufErgebnis(() => "Ende des Nachlaufs, der nicht auf eine Mail warten darf, die schon die Anfrage verschickt", () => lauf, t.signal);

test("Der Nachlauf startet, während die Mails eines frischen Widerrufs noch unterwegs sind: jede kommt nur einmal an", ZEITGRENZE, async (t) => {
  const { mail, absenden, bis, meldungVermerkt, nachlauf } = await ohneWiderrufe(t);
  const bestaetigungWeiter = mail.halteAn(KUNDE);
  const meldungWeiter = mail.halteAn(UNSERE_ADRESSE);
  try {
    const antwort = absenden();
    await bis(() => mail.versuche(KUNDE) > 0);
    await ohneAufVersandZuWarten(t, nachlauf());
    bestaetigungWeiter();
    assert.equal((await antwort).status, HTTP_OK);

    await bis(() => mail.versuche(UNSERE_ADRESSE) > 0);
    await ohneAufVersandZuWarten(t, nachlauf());
  } finally {
    bestaetigungWeiter();
    meldungWeiter();
  }
  await meldungVermerkt();
  for (const adresse of [KUNDE, UNSERE_ADRESSE]) assert.equal(mail.versuche(adresse), 1, `Mails an ${adresse}`);
});

async function klickeRueckgaengig({ mail, bis, rueckgaengig }) {
  const schluessel = schluesselAus(mail.an(KUNDE)[0]);
  const vorher = mail.versuche(UNSERE_ADRESSE);
  const { status, koerper } = await rueckgaengig(schluessel);
  assert.equal(status, HTTP_OK);
  assert.equal(koerper.status, "undone");
  await bis(() => mail.versuche(UNSERE_ADRESSE) > vorher);
  const [nummer, uuid] = schluessel.split(".");
  return { schluessel, nummer, uuid };
}

const KLICKS = [
  { wann: "eine Stunde nach dem Eingang", klickNach: 60 * MINUTE_MS },
  { wann: "20 Tage nach dem Eingang", klickNach: 20 * TAG_MS },
];

for (const { wann, klickNach } of KLICKS) {
  test(`Rückgängig gemacht ${wann}, und unsere Mail darüber scheitert: ab 10 Minuten nach dem Klick kommt sie genau einmal an, mit allen Angaben`, ZEITGRENZE, async (t) => {
    const hermes = await ohneWiderrufe(t);
    const { mail, absenden, meldungVermerkt, nachlauf } = hermes;
    assert.equal((await absenden()).status, HTTP_OK);
    await meldungVermerkt();

    nachEingang(klickNach);
    const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
    const { nummer, uuid } = await klickeRueckgaengig(hermes);
    wiederAnnehmen();
    const bisherigeVersuche = mail.versuche(UNSERE_ADRESSE);

    nachEingang(klickNach + 9 * MINUTE_MS);
    await nachlauf();
    assert.equal(mail.versuche(UNSERE_ADRESSE), bisherigeVersuche, "vor Ablauf von 10 Minuten kein neuer Versuch");

    for (const minuten of [10, 25, 40]) {
      nachEingang(klickNach + minuten * MINUTE_MS);
      await nachlauf();
      assert.equal(rueckgaengigMails(mail, nummer).length, 1, `Mails „rückgängig gemacht“ an uns, ${minuten} Minuten nach dem Klick`);
      assert.equal(mail.versuche(UNSERE_ADRESSE), bisherigeVersuche + 1, `Versuche an uns, ${minuten} Minuten nach dem Klick`);
    }
    const [{ text }] = rueckgaengigMails(mail, nummer);
    const { name, vertrag } = angaben();
    for (const inhalt of [name, vertrag, KUNDE, "23.12.2026, 15:10"]) assert.ok(text.includes(inhalt), `„${inhalt}“ fehlt:\n${text}`);
    assert.ok(!text.includes(uuid), `der Schlüssel steht nicht in unserer Mail:\n${text}`);
  });
}

test("Der Nachlauf startet, während die Mail „rückgängig gemacht“ noch unterwegs ist: wir bekommen sie nur einmal", ZEITGRENZE, async (t) => {
  const hermes = await ohneWiderrufe(t);
  const { mail, absenden, meldungVermerkt, rueckgaengigVermerkt, nachlauf } = hermes;
  assert.equal((await absenden()).status, HTTP_OK);
  await meldungVermerkt();

  const klickNach = 60 * MINUTE_MS;
  nachEingang(klickNach);
  const weiter = mail.halteAn(UNSERE_ADRESSE);
  let nummer;
  try {
    ({ nummer } = await klickeRueckgaengig(hermes));
    await ohneAufVersandZuWarten(t, nachlauf());
  } finally {
    weiter();
  }
  await rueckgaengigVermerkt();

  nachEingang(klickNach + 25 * MINUTE_MS);
  await nachlauf();
  assert.equal(rueckgaengigMails(mail, nummer).length, 1);
  assert.equal(mail.versuche(UNSERE_ADRESSE), 2, "eine Meldung über den Eingang und eine über das Rückgängigmachen");
});

test("Die Mail „rückgängig gemacht“ scheitert dauerhaft: Hermes versucht es 14 Tage ab dem Klick, dann nicht mehr; ein weiterer Klick bekommt dieselbe Antwort", ZEITGRENZE, async (t) => {
  const hermes = await ohneWiderrufe(t);
  const { mail, absenden, meldungVermerkt, nachlauf, rueckgaengig } = hermes;
  assert.equal((await absenden()).status, HTTP_OK);
  await meldungVermerkt();

  const klickNach = 20 * TAG_MS;
  nachEingang(klickNach);
  const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
  const { schluessel, nummer } = await klickeRueckgaengig(hermes);
  const bisherigeVersuche = mail.versuche(UNSERE_ADRESSE);
  for (const { wann, ms, weitere } of [
    { wann: "10 Minuten", ms: 10 * MINUTE_MS, weitere: 1 },
    { wann: "14 Tage weniger 1 Minute", ms: NACHSENDEN_MS - MINUTE_MS, weitere: 2 },
    { wann: "14 Tage und 15 Minuten", ms: NACHSENDEN_MS + 15 * MINUTE_MS, weitere: 2 },
  ]) {
    nachEingang(klickNach + ms);
    await nachlauf();
    assert.equal(mail.versuche(UNSERE_ADRESSE), bisherigeVersuche + weitere, `Versuche an uns ${wann} nach dem Klick`);
  }

  wiederAnnehmen();
  const { status, koerper } = await rueckgaengig(schluessel);
  assert.equal(status, HTTP_OK);
  assert.equal(koerper.status, "undone");
  const spaeterer = "spaeterer@kunde.example";
  assert.equal((await absenden({ email: spaeterer })).status, HTTP_OK);
  await meldungVermerkt(spaeterer);
  await nachlauf();
  assert.equal(rueckgaengigMails(mail, nummer).length, 0, "nach 14 Tagen geht keine Mail „rückgängig gemacht“ mehr raus");
});

for (const { fall, scheitert } of [
  { fall: "die Mail „rückgängig gemacht“ kam sofort an", scheitert: false },
  { fall: "auch die Mail „rückgängig gemacht“ ist gescheitert", scheitert: true },
]) {
  test(`Beim Rückgängigmachen sind die Mails zum Eingang noch offen (${fall}): nachgesendet wird keine davon, „rückgängig gemacht“ bekommen wir einmal`, ZEITGRENZE, async (t) => {
    const hermes = await ohneWiderrufe(t);
    const { mail, absenden, bis, rueckgaengigVermerkt, nachlauf, sql } = hermes;
    const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
    assert.equal((await absenden()).status, HTTP_OK);
    await bis(() => mail.versuche(UNSERE_ADRESSE) > 0);
    await sql("UPDATE widerruf SET bestaetigt_at = NULL");

    const klickNach = 60 * MINUTE_MS;
    nachEingang(klickNach);
    if (!scheitert) wiederAnnehmen();
    const { nummer } = await klickeRueckgaengig(hermes);
    if (!scheitert) await rueckgaengigVermerkt();
    wiederAnnehmen();

    for (const minuten of [10, 25]) {
      nachEingang(klickNach + minuten * MINUTE_MS);
      await nachlauf();
      assert.equal(mail.versuche(KUNDE), 1, "der Kunde bekommt keine Eingangsbestätigung mehr nachgesendet");
      const betreffe = mail.an(UNSERE_ADRESSE).map(({ betreff }) => betreff);
      assert.deepEqual(betreffe, [betreffRueckgaengig(nummer)], `Mails an uns, ${minuten} Minuten nach dem Klick`);
    }
  });
}

test("Widerrufe werden sechs Jahre nach Ende des Eingangsjahres gelöscht, gerechnet nach deutscher Zeit", ZEITGRENZE, async (t) => {
  const { absenden, meldungVermerkt, nachlauf, gespeichert } = await ohneWiderrufe(t);
  const mai = "mai-2026@kunde.example";
  const silvester = "silvester-2026@kunde.example";
  const neujahr = "neujahr-2027@kunde.example";
  for (const { email, eingang } of [
    { email: mai, eingang: "2026-05-15T10:00:00Z" },
    { email: silvester, eingang: "2026-12-31T22:30:00Z" },
    { email: neujahr, eingang: "2026-12-31T23:30:00Z" },
  ]) {
    stelleUhr(eingang);
    assert.equal((await absenden({ email })).status, HTTP_OK);
    await meldungVermerkt(email);
  }

  for (const { wann, zeitpunkt, bleiben } of [
    { wann: "am 31.12.2032 um 23:30", zeitpunkt: "2032-12-31T22:30:00Z", bleiben: [mai, silvester, neujahr] },
    { wann: "am 01.01.2033 um 00:30", zeitpunkt: "2032-12-31T23:30:00Z", bleiben: [neujahr] },
    { wann: "am 31.12.2033 um 23:30", zeitpunkt: "2033-12-31T22:30:00Z", bleiben: [neujahr] },
    { wann: "am 01.01.2034 um 00:30", zeitpunkt: "2033-12-31T23:30:00Z", bleiben: [] },
  ]) {
    stelleUhr(zeitpunkt);
    await nachlauf();
    assert.deepEqual(await gespeichert(), bleiben, `gespeichert ${wann} deutscher Zeit`);
  }
});
