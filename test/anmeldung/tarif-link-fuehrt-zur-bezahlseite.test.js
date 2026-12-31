import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const WORKOS_BASIS = "https://workos.tarif-link.invalid";
const HERMES_ADRESSE = "https://hermes.tarif-link.invalid";
const KUNDENBEREICH = "/app";
const STARTSEITE = "/";
const ANMELDEN = "/auth/login";
const NEUSTART_OHNE_TARIF = "/auth/login?retry=1";
const KONTOSTAND = "/api/self-service/billing/status?sprache=de";
const LOKAL = "127.0.0.1";
const VIELE_ANMELDUNGEN = 10_000;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_FOUND = 302;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

const [{ config }, { wireWebLogin }, { installGlobalMiddleware }, { oeffneFassadeAufTestdatenbank }] = await importNachUmgebung(
  { VOICE_TARIFF_DEFAULT_CENTS: "6" },
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/app.js"),
  () => import("../pg-helpers.js"),
);
Object.assign(config.billing, {
  paymentCurrency: "eur",
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
  stripeApiBase: "https://stripe.tarif-link.invalid",
  stripeStarterPriceId: "price_starter_tarif_link",
  stripeBusinessPriceId: "price_pro_tarif_link",
  stripeNumberSetupPriceId: "price_einrichtung_tarif_link",
});
Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
Object.assign(config.auth, {
  sessionSecret: WEB_SITZUNGS_GEHEIMNIS,
  workosApiBase: WORKOS_BASIS,
  oidcClientId: "client_tarif_link",
  oidcClientSecret: "secret_tarif_link",
  loginRateLimitPerMin: VIELE_ANMELDUNGEN,
});
Object.assign(config.server, { publicUrl: HERMES_ADRESSE, webDistDir: "website-gebaut" });
config.safety.rateLimitPerMin = VIELE_ANMELDUNGEN;

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
const runner = {
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
};

async function hermesStarten(konfiguration) {
  const app = express();
  installGlobalMiddleware({ app, config: konfiguration });
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration,
    store: speicher,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: KUNDENBEREICH,
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  after(() => new Promise((zu) => server.close(zu)));
  return `http://${LOKAL}:${server.address().port}`;
}

const hermes = await hermesStarten(config);

function browser(basis) {
  const cookies = new Map();

  async function sende(methode, pfad, body) {
    const cookie = [...cookies].map(([name, wert]) => `${name}=${wert}`).join("; ");
    const antwort = await request(methode, `${basis}${pfad}`, { cookie, body });
    for (const zeile of antwort.cookies ?? []) {
      const [name, wert] = zeile.split(";")[0].split(/=(.*)/s);
      if (/Max-Age=0\b/.test(zeile)) cookies.delete(name);
      else cookies.set(name, wert);
    }
    return antwort;
  }

  const oeffne = (pfad) => sende("GET", pfad);
  const meldeAb = (auswahl) => sende("POST", "/auth/logout", auswahl);

  async function zurAnmeldeseite(link) {
    const start = await oeffne(link);
    assert.equal(start.status, HTTP_FOUND, `${link} leitet zur Anmeldung`);
    const anmeldeseite = new URL(start.location);
    assert.equal(anmeldeseite.origin, WORKOS_BASIS, `${link} führt zur Anmeldung bei WorkOS`);
    const state = encodeURIComponent(anmeldeseite.searchParams.get("state"));
    return `/auth/callback?code=code_tarif_link&state=${state}`;
  }

  async function anmeldenUeber(link) {
    return oeffne(await zurAnmeldeseite(link));
  }

  async function anmeldenMitCookieVerlust(link) {
    const rueckweg = await zurAnmeldeseite(link);
    cookies.clear();
    return oeffne(rueckweg);
  }

  return { cookies, oeffne, meldeAb, zurAnmeldeseite, anmeldenUeber, anmeldenMitCookieVerlust };
}

function antwortVonWorkos({ konto, sitzung, ausfall }) {
  if (ausfall) return Response.json({ message: "Internal Server Error" }, { status: HTTP_SERVER_ERROR });
  const angaben = Buffer.from(JSON.stringify({ sid: sitzung })).toString("base64url");
  return Response.json({
    user: { id: konto, email: `${konto}@tarif-link.invalid`, email_verified: true },
    ...(sitzung && { access_token: `kopf.${angaben}.unterschrift` }),
  });
}

let laufnummer = 0;

async function mitBesucher(ablauf, basis = hermes) {
  laufnummer += 1;
  const id = `user_tarif_link_${laufnummer}`;
  const beiWorkos = { konto: id, sitzung: null, ausfall: false };
  const workos = (neu) => Object.assign(beiWorkos, neu);
  const nimmtAnderesKonto = () => workos({ konto: `${id}_anderes` });
  const fremdeAnfragen = [];
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (ziel, { method = "GET" } = {}) => {
    const adresse = String(ziel);
    if (adresse === `${WORKOS_BASIS}/user_management/authenticate`) return antwortVonWorkos(beiWorkos);
    fremdeAnfragen.push(`${method} ${adresse}`);
    return Response.json({ error: { message: "unerwartet" } }, { status: HTTP_NOT_FOUND });
  };
  try {
    await ablauf({ ...browser(basis), fremdeAnfragen, workos, nimmtAnderesKonto });
  } finally {
    globalThis.fetch = echtesFetch;
  }
}

function leitetAuf(antwort, ziel) {
  assert.deepEqual({ status: antwort.status, ziel: antwort.location }, { status: HTTP_FOUND, ziel });
}

const linksAuf = (html) => [...html.matchAll(/href="([^"]*)"/g)].map(([, ziel]) => ziel.replaceAll("&amp;", "&"));

function zeigtSitzungAbgelaufen(antwort, anmeldeLink) {
  assert.equal(antwort.status, HTTP_OK);
  assert.match(antwort.body, /Session expired/);
  assert.deepEqual(linksAuf(antwort.body), [anmeldeLink], "der einzige Link führt zurück zur Anmeldung");
}

const TARIFE = [
  ["Starter", "starter"],
  ["Pro", "business"],
];

for (const [name, tarif] of TARIFE) {
  const anmeldeLink = `/auth/login?tarif=${tarif}`;
  const bezahlseite = `/app/bezahlen?tarif=${tarif}`;

  test(`Wer sich mit gewähltem Tarif ${name} anmeldet, steht danach angemeldet auf der Bezahlseite mit diesem Tarif, und bei Stripe entsteht nichts`, async () => {
    await mitBesucher(async ({ oeffne, anmeldenUeber, fremdeAnfragen }) => {
      assert.equal((await oeffne(KONTOSTAND)).status, HTTP_UNAUTHORIZED, "vorher ist niemand angemeldet");
      leitetAuf(await anmeldenUeber(anmeldeLink), bezahlseite);
      assert.deepEqual(fremdeAnfragen, [], "die Anmeldung fragt nur WorkOS, nicht Stripe");
      assert.equal((await oeffne(KONTOSTAND)).status, HTTP_OK, "der Kunde ist angemeldet");
    });
  });

  test(`Gehen die Login-Cookies unterwegs verloren, startet die Anmeldung neu und führt trotzdem zur Bezahlseite mit ${name}`, async () => {
    await mitBesucher(async ({ anmeldenUeber, anmeldenMitCookieVerlust }) => {
      const neustart = await anmeldenMitCookieVerlust(anmeldeLink);
      assert.equal(neustart.status, HTTP_FOUND, "die Anmeldung startet von selbst neu");
      leitetAuf(await anmeldenUeber(neustart.location), bezahlseite);
    });
  });

  test(`Scheitert auch der zweite Versuch, behält der Link „Sign in again“ den Tarif ${name}`, async () => {
    await mitBesucher(async ({ anmeldenMitCookieVerlust }) => {
      const neustart = await anmeldenMitCookieVerlust(anmeldeLink);
      zeigtSitzungAbgelaufen(await anmeldenMitCookieVerlust(neustart.location), anmeldeLink);
    });
  });
}

const LAENGSTER_CODE = "A".repeat(500);
const GUTSCHEINE = [
  ["mit allen erlaubten Zeichen", "Midas_2026-X"],
  ["mit der größten Länge (500 Zeichen)", LAENGSTER_CODE],
  ["der wie ein Tarif heißt", "business"],
  ["der wie der Neustart heißt", "retry"],
];

for (const [fall, code] of GUTSCHEINE) {
  const anmeldeLink = `/auth/login?tarif=starter&gutschein=${code}`;
  const bezahlseite = `/app/bezahlen?tarif=starter&gutschein=${code}`;

  test(`Wer sich mit Tarif Starter und einem Gutscheincode ${fall} anmeldet, steht danach mit beidem auf der Bezahlseite`, async () => {
    await mitBesucher(async ({ anmeldenUeber }) => {
      leitetAuf(await anmeldenUeber(anmeldeLink), bezahlseite);
    });
  });

  test(`Gehen die Login-Cookies unterwegs verloren, startet die Anmeldung neu und behält Tarif Starter und den Gutscheincode ${fall}`, async () => {
    await mitBesucher(async ({ anmeldenUeber, anmeldenMitCookieVerlust }) => {
      const neustart = await anmeldenMitCookieVerlust(anmeldeLink);
      assert.equal(neustart.status, HTTP_FOUND, "die Anmeldung startet von selbst neu");
      leitetAuf(await anmeldenUeber(neustart.location), bezahlseite);
    });
  });

  test(`Scheitert auch der zweite Versuch, behält der Link „Sign in again“ Tarif Starter und den Gutscheincode ${fall}`, async () => {
    await mitBesucher(async ({ anmeldenMitCookieVerlust }) => {
      const neustart = await anmeldenMitCookieVerlust(anmeldeLink);
      zeigtSitzungAbgelaufen(await anmeldenMitCookieVerlust(neustart.location), anmeldeLink);
    });
  });
}

const UNGUELTIGE_GUTSCHEINE = [
  ["mit HTML", `gutschein=${encodeURIComponent('"><script>')}`],
  ["mit fremder Adresse", "gutschein=//boese.example"],
  ["mit angehängtem Tarif", "gutschein=a~business"],
  ["mit 501 Zeichen", `gutschein=${LAENGSTER_CODE}A`],
  ["ohne Inhalt", "gutschein="],
  ["doppelt angegeben", "gutschein=MIDAS&gutschein=MIDAS"],
  ["als Liste", "gutschein[]=MIDAS"],
];

for (const [fall, abfrage] of UNGUELTIGE_GUTSCHEINE) {
  test(`Ein ungültiger Gutscheincode im Anmelde-Link (${fall}) wird ignoriert, der Tarif Starter gilt weiter`, async () => {
    await mitBesucher(async ({ anmeldenUeber }) => {
      leitetAuf(await anmeldenUeber(`/auth/login?tarif=starter&${abfrage}`), "/app/bezahlen?tarif=starter");
    });
  });
}

for (const abfrage of ["gutschein=MIDAS", "tarif=gibtsnicht&gutschein=MIDAS", "gutschein=business"]) {
  test(`Ein Gutscheincode ohne gültigen Tarif (${abfrage}) führt in den Kundenbereich, auch nach einem Neustart`, async () => {
    await mitBesucher(async ({ anmeldenUeber, anmeldenMitCookieVerlust }) => {
      leitetAuf(await anmeldenUeber(`/auth/login?${abfrage}`), KUNDENBEREICH);
      const neustart = await anmeldenMitCookieVerlust(`/auth/login?${abfrage}`);
      leitetAuf(await anmeldenUeber(neustart.location), KUNDENBEREICH);
    });
  });
}

for (const [fall, angabe] of [
  ["HTML", '"><script>alert(1)</script>'],
  ["eine fremde Adresse", "//boese.example"],
  ["501 Zeichen", `${LAENGSTER_CODE}A`],
]) {
  test(`Steht im Rücksprung ohne Cookies statt des Gutscheincodes ${fall}, behält der Kunde nur den Tarif, und nichts daraus erscheint auf der Seite`, async () => {
    await mitBesucher(async ({ zurAnmeldeseite }) => {
      const gefaelscht = async (link) => {
        const echt = await zurAnmeldeseite(link);
        assert.ok(echt.includes("MIDAS"), `der Rücksprung trägt den Gutscheincode nicht weiter: ${echt}`);
        return echt.replace("MIDAS", encodeURIComponent(angabe));
      };
      const ersterVersuch = await gefaelscht("/auth/login?tarif=starter&gutschein=MIDAS");
      const zweiterVersuch = await gefaelscht("/auth/login?tarif=starter&gutschein=MIDAS&retry=1");
      const { oeffne: ohneCookies } = browser(hermes);
      leitetAuf(await ohneCookies(ersterVersuch), "/auth/login?tarif=starter&retry=1");
      const seite = await ohneCookies(zweiterVersuch);
      zeigtSitzungAbgelaufen(seite, "/auth/login?tarif=starter");
      assert.ok(!seite.body.includes(angabe), "die gefälschte Angabe steht nicht im HTML");
    });
  });
}

test("Ohne Tarif führt die Anmeldung in den Kundenbereich, auch nach einem Neustart", async () => {
  await mitBesucher(async ({ anmeldenUeber, anmeldenMitCookieVerlust }) => {
    leitetAuf(await anmeldenUeber(ANMELDEN), KUNDENBEREICH);
    const neustart = await anmeldenMitCookieVerlust(ANMELDEN);
    leitetAuf(neustart, NEUSTART_OHNE_TARIF);
    leitetAuf(await anmeldenUeber(neustart.location), KUNDENBEREICH);
  });
});

test("Scheitert auch der zweite Versuch ohne Tarif, führt „Sign in again“ zur einfachen Anmeldung", async () => {
  await mitBesucher(async ({ anmeldenMitCookieVerlust }) => {
    const neustart = await anmeldenMitCookieVerlust(ANMELDEN);
    zeigtSitzungAbgelaufen(await anmeldenMitCookieVerlust(neustart.location), ANMELDEN);
  });
});

const UNGUELTIGE_TARIFE = [
  "tarif=gibtsnicht",
  "tarif=pro",
  "tarif=",
  "tarif=https://boese.example",
  "tarif=//boese.example",
  "tarif=starter&tarif=business",
  "tarif=starter&tarif=starter",
  "tarif[]=starter",
];

for (const abfrage of UNGUELTIGE_TARIFE) {
  test(`Ein ungültiger Tarif im Anmelde-Link (${abfrage}) wird ignoriert: der Kunde landet im Kundenbereich`, async () => {
    await mitBesucher(async ({ anmeldenUeber }) => {
      leitetAuf(await anmeldenUeber(`/auth/login?${abfrage}`), KUNDENBEREICH);
    });
  });
}

const GEFAELSCHTE_ANGABEN = ["gibtsnicht", "https://boese.example", "//boese.example", '"><script>alert(1)</script>'];

for (const angabe of GEFAELSCHTE_ANGABEN) {
  const state = encodeURIComponent(`abc~${angabe}`);

  test(`Ein gefälschter Rücksprung ohne Cookies (${angabe}) führt nur zur einfachen Anmeldung, nichts daraus erscheint auf der Seite`, async () => {
    await mitBesucher(async ({ oeffne }) => {
      leitetAuf(await oeffne(`/auth/callback?code=x&state=${state}`), NEUSTART_OHNE_TARIF);
      const seite = await oeffne(`/auth/callback?code=x&state=${state}~retry`);
      zeigtSitzungAbgelaufen(seite, ANMELDEN);
      assert.ok(!seite.body.includes(angabe), "die gefälschte Angabe steht nicht im HTML");
    });
  });
}

for (const [fall, abfrage] of [
  ["ohne state", "code=x"],
  ["mit doppeltem state", "code=x&state=a~starter&state=b"],
]) {
  test(`Ein Rücksprung ohne Cookies ${fall} startet die Anmeldung ohne Tarif neu`, async () => {
    await mitBesucher(async ({ oeffne }) => {
      leitetAuf(await oeffne(`/auth/callback?${abfrage}`), NEUSTART_OHNE_TARIF);
    });
  });
}

test("Ist keine Website eingebunden, führt die Anmeldung auch mit Tarif auf die Startseite, denn eine Bezahlseite gibt es dort nicht", async () => {
  const ohneWebsite = await hermesStarten({ ...config, server: { ...config.server, webDistDir: "" } });
  await mitBesucher(async ({ anmeldenUeber }) => {
    leitetAuf(await anmeldenUeber("/auth/login?tarif=starter"), STARTSEITE);
  }, ohneWebsite);
});

test("Auch bei abgeschalteter Selbstbedienung führt die Anmeldung mit Tarif zur Bezahlseite", async () => {
  const ohneSelbstbedienung = await hermesStarten({ ...config, tenancy: { ...config.tenancy, selfServiceEnabled: false } });
  await mitBesucher(async ({ anmeldenUeber }) => {
    leitetAuf(await anmeldenUeber("/auth/login?tarif=starter"), "/app/bezahlen?tarif=starter");
  }, ohneSelbstbedienung);
});

const STARTER_MIT_GUTSCHEIN = { tarif: "starter", gutschein: "SOMMER26" };
const BEZAHLSEITE_MIT_GUTSCHEIN = "/app/bezahlen?tarif=starter&gutschein=SOMMER26";

async function meldetSichAb({ oeffne, meldeAb, auswahl }) {
  const antwort = await meldeAb(auswahl);
  assert.equal(antwort.status, HTTP_NO_CONTENT, "das Abmelden klappt");
  assert.equal((await oeffne(KONTOSTAND)).status, HTTP_UNAUTHORIZED, "danach ist niemand mehr angemeldet");
}

const nachAbmeldenMit = (auswahl, ablauf) =>
  mitBesucher(async (besucher) => {
    leitetAuf(await besucher.anmeldenUeber(ANMELDEN), KUNDENBEREICH);
    await meldetSichAb({ ...besucher, auswahl });
    besucher.nimmtAnderesKonto();
    await ablauf(besucher);
  });

for (const { fall, sitzung, status } of [
  { fall: "mit einer Sitzung bei WorkOS", sitzung: "session_tarif_link", status: HTTP_OK },
  { fall: "ohne Sitzung bei WorkOS", sitzung: null, status: HTTP_NO_CONTENT },
]) {
  test(`Wer sich auf der Bezahlseite ${fall} abmeldet und mit einem anderen Konto anmeldet, steht wieder vor dem gewählten Tarif mit seinem Gutschein`, async () => {
    await mitBesucher(async ({ meldeAb, anmeldenUeber, workos, nimmtAnderesKonto }) => {
      workos({ sitzung });
      leitetAuf(await anmeldenUeber(ANMELDEN), KUNDENBEREICH);
      assert.equal((await meldeAb(STARTER_MIT_GUTSCHEIN)).status, status);
      nimmtAnderesKonto();
      leitetAuf(await anmeldenUeber(ANMELDEN), BEZAHLSEITE_MIT_GUTSCHEIN);
    });
  });
}

test("Nach dem Kontowechsel ohne Gutschein gilt der gewählte Tarif Pro weiter", async () => {
  await nachAbmeldenMit({ tarif: "business" }, async ({ anmeldenUeber }) => {
    leitetAuf(await anmeldenUeber(ANMELDEN), "/app/bezahlen?tarif=business");
  });
});

test("Öffnet der Kunde nach dem Abmelden die Anmeldung zweimal, gelten Tarif und Gutschein weiter", async () => {
  await nachAbmeldenMit(STARTER_MIT_GUTSCHEIN, async ({ zurAnmeldeseite, anmeldenUeber }) => {
    await zurAnmeldeseite(ANMELDEN);
    leitetAuf(await anmeldenUeber(ANMELDEN), BEZAHLSEITE_MIT_GUTSCHEIN);
  });
});

test("Scheitert die Anmeldung nach dem Kontowechsel, weil WorkOS ausfällt, gelten Tarif und Gutschein beim nächsten Versuch weiter", async () => {
  await nachAbmeldenMit(STARTER_MIT_GUTSCHEIN, async ({ anmeldenUeber, workos }) => {
    workos({ ausfall: true });
    assert.equal((await anmeldenUeber(ANMELDEN)).status, HTTP_UNAUTHORIZED);
    workos({ ausfall: false });
    leitetAuf(await anmeldenUeber(ANMELDEN), BEZAHLSEITE_MIT_GUTSCHEIN);
  });
});

test("Die gemerkte Auswahl gilt für eine Anmeldung: Die nächste führt wieder in den Kundenbereich", async () => {
  await nachAbmeldenMit(STARTER_MIT_GUTSCHEIN, async ({ anmeldenUeber }) => {
    leitetAuf(await anmeldenUeber(ANMELDEN), BEZAHLSEITE_MIT_GUTSCHEIN);
    leitetAuf(await anmeldenUeber(ANMELDEN), KUNDENBEREICH);
  });
});

test("Wer sich danach im Kundenbereich abmeldet, landet bei der nächsten Anmeldung im Kundenbereich, nicht bei der früher gemerkten Auswahl", async () => {
  await nachAbmeldenMit(STARTER_MIT_GUTSCHEIN, async ({ oeffne, meldeAb, anmeldenUeber }) => {
    await meldetSichAb({ oeffne, meldeAb });
    leitetAuf(await anmeldenUeber(ANMELDEN), KUNDENBEREICH);
  });
});

test("Ein Tarif im Anmelde-Link geht der gemerkten Auswahl vor, und der gemerkte Gutschein gilt für ihn nicht", async () => {
  await nachAbmeldenMit(STARTER_MIT_GUTSCHEIN, async ({ anmeldenUeber }) => {
    leitetAuf(await anmeldenUeber("/auth/login?tarif=business"), "/app/bezahlen?tarif=business");
  });
});

for (const [fall, auswahl, ziel] of [
  ["ein unbekannter Tarif", { tarif: "gibtsnicht", gutschein: "SOMMER26" }, KUNDENBEREICH],
  ["ein Gutschein ohne Tarif", { gutschein: "SOMMER26" }, KUNDENBEREICH],
  ["ein Tarif als Liste", { tarif: ["starter"] }, KUNDENBEREICH],
  ["ein Tarif als Objekt", { tarif: { slug: "starter" } }, KUNDENBEREICH],
  ["eine Liste statt der Auswahl", ["starter"], KUNDENBEREICH],
  ["ein Gutschein mit HTML", { tarif: "starter", gutschein: '"><script>' }, "/app/bezahlen?tarif=starter"],
  ["ein Gutschein als Zahl", { tarif: "starter", gutschein: 26 }, "/app/bezahlen?tarif=starter"],
  ["ein Gutschein als Liste", { tarif: "starter", gutschein: ["SOMMER26"] }, "/app/bezahlen?tarif=starter"],
]) {
  test(`Kommt beim Abmelden ${fall} an, klappt das Abmelden trotzdem, und die nächste Anmeldung führt nach ${ziel}`, async () => {
    await nachAbmeldenMit(auswahl, async ({ anmeldenUeber }) => {
      leitetAuf(await anmeldenUeber(ANMELDEN), ziel);
    });
  });
}

test("Eine im Browser veränderte Auswahl wird ignoriert: Die Anmeldung klappt und führt in den Kundenbereich", async () => {
  await nachAbmeldenMit({ tarif: "starter" }, async ({ cookies, meldeAb, anmeldenUeber }) => {
    const [[name, starter] = []] = cookies;
    assert.ok(name, "nach dem Abmelden merkt sich der Browser keine Auswahl");
    await meldeAb({ tarif: "business" });
    const business = cookies.get(name);
    const inhalt = business.slice(0, business.lastIndexOf("."));
    const fremdeUnterschrift = starter.slice(starter.lastIndexOf("."));
    cookies.set(name, `${inhalt}${fremdeUnterschrift}`);
    leitetAuf(await anmeldenUeber(ANMELDEN), KUNDENBEREICH);
  });
});
