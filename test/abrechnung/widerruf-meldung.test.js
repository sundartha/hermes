import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { angaben, EINGANG_ISO, starteHermesMitMail, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 30_000 };
const MAIL_FRIST_MS = 10_000;
const HTTP_OK = 200;
const UNSERE_ADRESSE = "kontakt@sundartha.com";
const EINGANG_DEUTSCH = "23.12.2026, 15:10 Uhr (deutsche Zeit)";
const KEIN_EINDEUTIGES_KONTO = /kein eindeutiges Konto/i;
const BESTAETIGUNG_FEHLT = /Eingangsbestätigung[^\n]*\bnicht\b/i;
const KONTOSUCHE = /\baccount\b/i;
const ANGABEN_UNGEPRUEFT = /nicht geprüft/i;
const LEERER_WERT = /^[^\n]*: (,|$)/m;

const MANDANTEN = [
  { id: "t_widerruf_einzel", abo: "sub_widerruf_einzel", kunde: "cus_widerruf_einzel" },
  { id: "t_widerruf_team", abo: "sub_widerruf_team", kunde: "cus_widerruf_team" },
  { id: "t_widerruf_doppelt_a", abo: "sub_widerruf_doppelt_a", kunde: "cus_widerruf_doppelt_a" },
  { id: "t_widerruf_doppelt_b", abo: "sub_widerruf_doppelt_b", kunde: "cus_widerruf_doppelt_b" },
];
const [EINZEL, TEAM, DOPPELT_A, DOPPELT_B] = MANDANTEN;
const OHNE_ABO = "t_widerruf_ohne_abo";
const LOGINS = [
  { email: "einzel@kunde.example", mandant: EINZEL.id },
  { email: "team@kunde.example", mandant: TEAM.id },
  { email: "team@kunde.example", mandant: TEAM.id },
  { email: "doppelt@kunde.example", mandant: DOPPELT_A.id },
  { email: "doppelt@kunde.example", mandant: DOPPELT_B.id },
  { email: "ohne-abo@kunde.example", mandant: OHNE_ABO },
];
const BESTAND = [
  ...MANDANTEN.map(({ id, abo, kunde }) => ({
    text: `INSERT INTO tenant (id, status, stripe_customer_id, stripe_subscription_id, stripe_plan_slug, abo_zustand)
      VALUES ($1, 'active', $2, $3, 'starter', 'aktiv')`,
    werte: [id, kunde, abo],
  })),
  { text: "INSERT INTO tenant (id, status) VALUES ($1, 'active')", werte: [OHNE_ABO] },
  ...LOGINS.map(({ email, mandant }, nummer) => ({
    text: "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)",
    werte: [`login-${nummer}`, email, mandant],
  })),
];
const ALLE_KENNUNGEN = [...MANDANTEN.flatMap(({ id, abo }) => [id, abo]), OHNE_ABO];

const anStripe = [];
let stripe;
let hermes;

before(async () => {
  stripe = await starteAttrappe((req, res) => {
    let rumpf = "";
    req.on("data", (stueck) => (rumpf += stueck));
    req.on("end", () => {
      anStripe.push({ methode: req.method, pfad: req.url, rumpf });
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [], has_more: false }));
    });
  });
  hermes = await starteHermesMitMail({ env: { STRIPE_API_BASE: stripe.url }, vorStart: BESTAND });
});
after(async () => {
  await hermes?.beenden();
  await stripe?.close();
});

const erklaerung = (email) => angaben({ email, vertrag: "Telefonassistent, bestellt am 20.12.2026" });

const meldungenZu = (email) => hermes.mail.an(UNSERE_ADRESSE).filter(({ text }) => text.includes(email));

async function warteAufMail(t, bedingung, fehlt) {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(MAIL_FRIST_MS)]);
  await hermes.srv.warteBis({ signal }, bedingung, [hermes.mail.ereignisse]).catch((ursache) => {
    throw new Error(`${fehlt} (gewartet: ${MAIL_FRIST_MS} ms)`, { cause: ursache });
  });
}

async function gemeldetAt(email) {
  const { rows } = await hermes.srv.sql("SELECT gemeldet_at FROM widerruf WHERE email = $1", [email]);
  return rows.map(({ gemeldet_at }) => gemeldet_at);
}

async function warteAufVermerk(t, email) {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(MAIL_FRIST_MS)]);
  await hermes.srv.warteBis({ signal }, async () => (await gemeldetAt(email)).some(Boolean)).catch((ursache) => {
    throw new Error(`zum Widerruf von ${email} steht kein Vermerk „gemeldet“ in der Datenbank (gewartet: ${MAIL_FRIST_MS} ms)`, { cause: ursache });
  });
}

async function meldungZu(t, email) {
  await warteAufMail(t, () => meldungenZu(email).length > 0, `keine Mail an ${UNSERE_ADRESSE} zum Widerruf von ${email}`);
  const meldungen = meldungenZu(email);
  assert.equal(meldungen.length, 1, "genau eine Meldung an uns");
  return meldungen[0];
}

function pruefeNennt(text, inhalte) {
  for (const inhalt of inhalte) assert.ok(text.includes(inhalt), `unsere Meldung nennt „${inhalt}“:\n${text}`);
}

function pruefeNenntNicht(text, inhalte) {
  for (const inhalt of inhalte) assert.ok(!text.includes(inhalt), `unsere Meldung nennt „${inhalt}“ nicht:\n${text}`);
}

const EINDEUTIG = [
  { fall: "ein Konto, Adresse in anderer Groß-/Kleinschreibung", email: "Einzel@Kunde.Example", mandant: EINZEL },
  { fall: "zwei Logins beim selben Mandanten", email: "team@kunde.example", mandant: TEAM },
];

for (const { fall, email, mandant } of EINDEUTIG) {
  test(`Widerruf eines Kunden (${fall}): wir bekommen eine Mail mit seinen Angaben, Konto, Tarif und Stripe-Abo`, ZEITGRENZE, async (t) => {
    const angegeben = erklaerung(email);
    assert.equal((await widerrufe(hermes.srv, angegeben)).status, HTTP_OK);

    const { text } = await meldungZu(t, email);
    pruefeNennt(text, [angegeben.name, angegeben.vertrag, email, "23.12.2026, 15:10", mandant.id, mandant.abo]);
    assert.match(text, /\bstarter\b/i, "der Tarif steht in der Meldung");
    assert.match(text, /\baktiv\b/i, "der Zustand des Abos steht in der Meldung");
    assert.doesNotMatch(text, KEIN_EINDEUTIGES_KONTO);
    assert.doesNotMatch(text, BESTAETIGUNG_FEHLT);
    assert.match(text, ANGABEN_UNGEPRUEFT, "unsere Meldung sagt, dass die Angaben aus dem öffentlichen Formular nicht geprüft sind");
  });
}

test("Ist unsere Meldung angenommen, steht der Widerruf mit dem Zeitpunkt als gemeldet in der Datenbank", ZEITGRENZE, async (t) => {
  const email = "vermerk@kunde.example";
  assert.equal((await widerrufe(hermes.srv, erklaerung(email))).status, HTTP_OK);
  await meldungZu(t, email);

  await warteAufVermerk(t, email);
  const vermerke = await gemeldetAt(email);
  assert.equal(vermerke.length, 1, "genau ein Widerruf zu dieser Adresse");
  assert.equal(new Date(vermerke[0]).toISOString(), new Date(EINGANG_ISO).toISOString(), "gemeldet zum Zeitpunkt der Meldung");
});

test("Widerruf eines Kunden ohne Abo: unsere Mail nennt sein Konto und keine leeren Platzhalter", ZEITGRENZE, async (t) => {
  const email = "ohne-abo@kunde.example";
  assert.equal((await widerrufe(hermes.srv, erklaerung(email))).status, HTTP_OK);

  const { text } = await meldungZu(t, email);
  pruefeNennt(text, [OHNE_ABO]);
  assert.doesNotMatch(text, /\b(null|undefined)\b/);
  assert.doesNotMatch(text, LEERER_WERT, "keine Angabe in unserer Meldung bleibt leer");
});

const NICHT_EINDEUTIG = [
  { fall: "kein Konto", email: "unbekannt@kunde.example" },
  { fall: "Konten bei zwei Mandanten", email: "doppelt@kunde.example" },
];

for (const { fall, email } of NICHT_EINDEUTIG) {
  test(`Widerruf mit einer Adresse ohne eindeutiges Konto (${fall}): unsere Mail sagt das und nennt keine Kennung`, ZEITGRENZE, async (t) => {
    const angegeben = erklaerung(email);
    assert.equal((await widerrufe(hermes.srv, angegeben)).status, HTTP_OK);

    const { text } = await meldungZu(t, email);
    pruefeNennt(text, [angegeben.name, angegeben.vertrag, email, "23.12.2026, 15:10"]);
    assert.match(text, KEIN_EINDEUTIGES_KONTO);
    pruefeNenntNicht(text, ALLE_KENNUNGEN);
  });
}

test("Unsere Mail über einen Widerruf nennt als ersten Schritt, nach einer Mail „rückgängig gemacht“ zu sehen, danach die übrigen Schritte", ZEITGRENZE, async (t) => {
  const email = "schritte@kunde.example";
  assert.equal((await widerrufe(hermes.srv, erklaerung(email))).status, HTTP_OK);

  const { text } = await meldungZu(t, email);
  const schritte = text.slice(text.indexOf("Zu tun:")).split("\n").filter((zeile) => /^\d+\. /.test(zeile));
  const erwartet = [/^1\. .*rückgängig gemacht/, /^2\. .*Angaben zum Konto/, /^3\. .*rechtzeitig/, /^4\. .*Abo in Stripe/, /^5\. .*erstatten/];
  assert.equal(schritte.length, erwartet.length, `Schritte unter „Zu tun“:\n${text}`);
  for (const [stelle, schritt] of erwartet.entries()) assert.match(schritte[stelle], schritt);
});

const FRISTEN = [
  { fall: "über den Jahreswechsel", eingang: EINGANG_ISO, erstattenBis: "06.01.2027" },
  { fall: "kurz vor Mitternacht, Beginn der Sommerzeit in der Frist", eingang: "2026-03-20T22:30:00Z", erstattenBis: "03.04.2026" },
  { fall: "kurz nach Mitternacht, Ende der Sommerzeit in der Frist", eingang: "2026-10-19T22:30:00Z", erstattenBis: "03.11.2026" },
];

for (const [nummer, { fall, eingang, erstattenBis }] of FRISTEN.entries()) {
  test(`Erstattungsfrist ${fall}: Betreff und Text unserer Mail nennen den ${erstattenBis}`, ZEITGRENZE, async (t) => {
    const email = `frist-${nummer}@kunde.example`;
    await hermes.srv.uhr.stellen(eingang);
    try {
      assert.equal((await widerrufe(hermes.srv, erklaerung(email))).status, HTTP_OK);
      const { betreff, text } = await meldungZu(t, email);
      assert.ok(betreff.includes(erstattenBis), `Betreff: ${betreff}`);
      pruefeNennt(text, [erstattenBis]);
    } finally {
      await hermes.srv.uhr.stellen(EINGANG_ISO);
    }
  });
}

const HAENGER = [
  {
    fall: "der Versand unserer Meldung hängt",
    email: "einzel@kunde.example",
    anhalten: async () => hermes.mail.halteAn(UNSERE_ADRESSE),
  },
  {
    fall: "die Suche nach dem Konto hängt",
    email: "haenger-konto@kunde.example",
    anhalten: async () => {
      await hermes.srv.stoeren.haengend(KONTOSUCHE);
      return () => hermes.srv.stoeren.aufheben();
    },
  },
];

for (const { fall, email, anhalten } of HAENGER) {
  test(`Der Kunde bekommt seine Antwort auch, während ${fall}; mit und ohne Konto dieselbe`, ZEITGRENZE, async (t) => {
    const weiter = await anhalten();
    try {
      const { status, koerper } = await widerrufe(hermes.srv, erklaerung(email));
      assert.equal(status, HTTP_OK);
      assert.deepEqual(koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
    } finally {
      await weiter();
    }
    await meldungZu(t, email);
  });
}

test("Die Bestätigung an den Kunden ist gescheitert: unsere Mail sagt, dass sie noch nicht raus ist", ZEITGRENZE, async (t) => {
  const email = "bestaetigung-fehlt@kunde.example";
  hermes.mail.lehneAb(email);
  const { status, koerper } = await widerrufe(hermes.srv, erklaerung(email));
  assert.equal(status, HTTP_OK);
  assert.equal(koerper.confirmationSent, false);

  const { text } = await meldungZu(t, email);
  assert.match(text, BESTAETIGUNG_FEHLT);
});

test("Nur unsere Mail scheitert: der Kunde hat seine Bestätigung, und seine Daten stehen nicht im Log", ZEITGRENZE, async (t) => {
  const angegeben = { ...erklaerung("meldung-scheitert@kunde.example"), name: "Mona Meldungsfehler" };
  const { mail, srv } = hermes;
  const vorher = mail.versuche(UNSERE_ADRESSE);
  const wiederAnnehmen = mail.lehneAb(UNSERE_ADRESSE);
  try {
    const { status, koerper } = await widerrufe(srv, angegeben);
    assert.equal(status, HTTP_OK);
    assert.deepEqual(koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
    assert.equal(mail.an(angegeben.email).length, 1);
    await warteAufMail(t, () => mail.versuche(UNSERE_ADRESSE) > vorher, `kein Versuch, ${UNSERE_ADRESSE} zu benachrichtigen`);
  } finally {
    wiederAnnehmen();
  }
  const danach = "nach-meldungsfehler@kunde.example";
  assert.equal((await widerrufe(srv, erklaerung(danach))).status, HTTP_OK, "Hermes nimmt weiter Widerrufe an");
  await meldungZu(t, danach);
  await warteAufVermerk(t, danach);
  assert.deepEqual(await gemeldetAt(angegeben.email), [null], "die gescheiterte Meldung steht nicht als gemeldet in der Datenbank");
  for (const angabe of [angegeben.name, angegeben.email]) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
});

test("Ein Widerruf ändert und liest nichts bei Stripe, auch nicht bei einem Kunden mit Abo", ZEITGRENZE, async (t) => {
  const email = "EINZEL@kunde.example";
  const vorher = anStripe.length;
  assert.equal((await widerrufe(hermes.srv, erklaerung(email))).status, HTTP_OK);
  await meldungZu(t, email);
  assert.deepEqual(anStripe.slice(vorher), []);
});
