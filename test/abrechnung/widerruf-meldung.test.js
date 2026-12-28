import assert from "node:assert/strict";
import { after, test } from "node:test";

import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { angaben, EINGANG_ISO, starteHermesAmNachbau, UNSERE_ADRESSE, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 30_000 };
const HTTP_OK = 200;
const EINGANG_DEUTSCH = "23.12.2026, 15:10 Uhr (deutsche Zeit)";
const KEIN_EINDEUTIGES_KONTO = /kein eindeutiges Konto/i;
const BESTAETIGUNG_FEHLT = /Eingangsbestätigung[^\n]*\bnicht\b/i;
const LEERER_WERT = /^[^\n]*: (,|$)/m;

const MANDANTEN = [
  { id: "t_widerruf_einzel", abo: "sub_widerruf_einzel", kunde: "cus_widerruf_einzel" },
  { id: "t_widerruf_team", abo: "sub_widerruf_team", kunde: "cus_widerruf_team" },
  { id: "t_widerruf_haenger", abo: "sub_widerruf_haenger", kunde: "cus_widerruf_haenger" },
  { id: "t_widerruf_stripe", abo: "sub_widerruf_stripe", kunde: "cus_widerruf_stripe" },
  { id: "t_widerruf_doppelt_a", abo: "sub_widerruf_doppelt_a", kunde: "cus_widerruf_doppelt_a" },
  { id: "t_widerruf_doppelt_b", abo: "sub_widerruf_doppelt_b", kunde: "cus_widerruf_doppelt_b" },
];
const [EINZEL, TEAM, HAENGER, STRIPE, DOPPELT_A, DOPPELT_B] = MANDANTEN;
const OHNE_ABO = "t_widerruf_ohne_abo";
const LOGINS = [
  { email: "einzel@kunde.example", mandant: EINZEL.id },
  { email: "team@kunde.example", mandant: TEAM.id },
  { email: "team@kunde.example", mandant: TEAM.id },
  { email: "haenger-konto@kunde.example", mandant: HAENGER.id },
  { email: "stripe@kunde.example", mandant: STRIPE.id },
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

const { srv, nachbau, mailsAn, meldungZu, lehneMailAb, halteMailAn } = await starteHermesAmNachbau({ after }, BESTAND);

const erklaerung = (email) => angaben({ email, vertrag: "Telefonassistent, bestellt am 20.12.2026" });

async function gemeldetAt(email) {
  const { rows } = await srv.sql("SELECT gemeldet_at FROM widerruf WHERE email = $1", [email]);
  return rows.map(({ gemeldet_at }) => gemeldet_at);
}

async function warteAufVermerk(t, email) {
  const vermerkt = async () => (await gemeldetAt(email)).some(Boolean);
  await warteAuf(() => `Vermerk „gemeldet“ in der Datenbank zum Widerruf von ${email}`, (signal) => srv.warteBis({ signal }, vermerkt), t.signal);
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
    assert.equal((await widerrufe(srv, angegeben)).status, HTTP_OK);

    const { text } = await meldungZu(t, email);
    pruefeNennt(text, [angegeben.name, angegeben.vertrag, email, "23.12.2026, 15:10", mandant.id, mandant.abo]);
    assert.match(text, /\bstarter\b/i, "der Tarif steht in der Meldung");
    assert.match(text, /\baktiv\b/i, "der Zustand des Abos steht in der Meldung");
    assert.doesNotMatch(text, KEIN_EINDEUTIGES_KONTO);
    assert.doesNotMatch(text, BESTAETIGUNG_FEHLT);
  });
}

test("Ist unsere Meldung angenommen, steht der Widerruf mit dem Zeitpunkt als gemeldet in der Datenbank", ZEITGRENZE, async (t) => {
  const email = "vermerk@kunde.example";
  assert.equal((await widerrufe(srv, erklaerung(email))).status, HTTP_OK);
  await meldungZu(t, email);

  await warteAufVermerk(t, email);
  const vermerke = await gemeldetAt(email);
  assert.equal(vermerke.length, 1, "genau ein Widerruf zu dieser Adresse");
  assert.equal(new Date(vermerke[0]).toISOString(), new Date(EINGANG_ISO).toISOString(), "gemeldet zum Zeitpunkt der Meldung");
});

test("Widerruf eines Kunden ohne Abo: unsere Mail nennt sein Konto und keine leeren Platzhalter", ZEITGRENZE, async (t) => {
  const email = "ohne-abo@kunde.example";
  assert.equal((await widerrufe(srv, erklaerung(email))).status, HTTP_OK);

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
    assert.equal((await widerrufe(srv, angegeben)).status, HTTP_OK);

    const { text } = await meldungZu(t, email);
    pruefeNennt(text, [angegeben.name, angegeben.vertrag, email, "23.12.2026, 15:10"]);
    assert.match(text, KEIN_EINDEUTIGES_KONTO);
    pruefeNenntNicht(text, ALLE_KENNUNGEN);
  });
}

test("Der Versand unserer Meldung hängt: der Kunde hat seine Antwort trotzdem", ZEITGRENZE, async (t) => {
  const email = "haenger-versand@kunde.example";
  const weiter = await halteMailAn(UNSERE_ADRESSE);
  assert.deepEqual((await widerrufe(srv, erklaerung(email))).koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
  await meldungZu(t, email);
  assert.deepEqual(await gemeldetAt(email), [null], "Testaufbau: der Versand unserer Meldung hängt wirklich noch");
  await weiter();
  await warteAufVermerk(t, email);
});

test("Die Suche nach dem Konto hängt: der Kunde hat seine Antwort trotzdem, wir bekommen die Meldung danach", ZEITGRENZE, async (t) => {
  const email = "haenger-konto@kunde.example";
  const suche = await halteDatenbankAn(t, srv, { tabelle: "account", bei: "lesen", wenn: `gelesen.email = '${email}'` });
  assert.deepEqual((await widerrufe(srv, erklaerung(email))).koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
  await suche.erreicht(t);
  await suche.beheben();
  pruefeNennt((await meldungZu(t, email)).text, [HAENGER.id, HAENGER.abo]);
});

test("Die Bestätigung an den Kunden ist gescheitert: unsere Mail sagt, dass sie noch nicht raus ist", ZEITGRENZE, async (t) => {
  const email = "bestaetigung-fehlt@kunde.example";
  await lehneMailAb(email);
  const { status, koerper } = await widerrufe(srv, erklaerung(email));
  assert.equal(status, HTTP_OK);
  assert.equal(koerper.confirmationSent, false);

  const { text } = await meldungZu(t, email);
  assert.match(text, BESTAETIGUNG_FEHLT);
});

test("Nur unsere Mail scheitert: der Kunde hat seine Bestätigung, der Widerruf gilt nicht als gemeldet, und seine Daten stehen nicht im Log", ZEITGRENZE, async (t) => {
  const angegeben = { ...erklaerung("meldung-scheitert@kunde.example"), name: "Mona Meldungsfehler" };
  await lehneMailAb(UNSERE_ADRESSE);
  const { status, koerper } = await widerrufe(srv, angegeben);
  assert.equal(status, HTTP_OK);
  assert.deepEqual(koerper, { receivedAt: EINGANG_DEUTSCH, confirmationSent: true });
  assert.equal((await mailsAn(angegeben.email)).length, 1);
  await meldungZu(t, angegeben.email);

  const danach = "nach-meldungsfehler@kunde.example";
  assert.equal((await widerrufe(srv, erklaerung(danach))).status, HTTP_OK, "Hermes nimmt weiter Widerrufe an");
  await warteAufVermerk(t, danach);
  assert.deepEqual(await gemeldetAt(angegeben.email), [null], "die gescheiterte Meldung steht nicht als gemeldet in der Datenbank");
  for (const angabe of [angegeben.name, angegeben.email]) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
});

test("Ein Widerruf ändert und liest nichts bei Stripe, auch nicht bei einem Kunden mit Abo", ZEITGRENZE, async (t) => {
  const email = "stripe@kunde.example";
  const anStripe = async () => (await nachbau.anfragen()).filter(({ pfad }) => pfad.startsWith("/v1/"));
  const vorher = await anStripe();
  assert.equal((await widerrufe(srv, erklaerung(email))).status, HTTP_OK);
  pruefeNennt((await meldungZu(t, email)).text, [STRIPE.abo]);
  await warteAufVermerk(t, email);
  assert.deepEqual(await anStripe(), vorher);
});
