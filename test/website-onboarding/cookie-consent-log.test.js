import { test } from "node:test";
import assert from "node:assert/strict";

import { starteGeplantenLauf } from "../../src/utils/eingang.ts";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { mitCookieProtokoll, websiteDienst } from "../helpers/cookie-consent-dienst.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

const CONSENT_ID = "3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f";
const VALID = Object.freeze({ id: CONSENT_ID, version: 1, statistics: true, marketing: false });
const SITE_ORIGIN = "https://sundartha.com";
const ZEILE = Object.freeze({ consent_id: CONSENT_ID, version: 1, statistics: true, marketing: false, site: "sundartha.com" });
const JSON_TYP = "application/json";
const OVERSIZED_BODY_BYTES = 2048;
const RETENTION_DAYS = 1095;
const DAYS_OVER_RETENTION = RETENTION_DAYS + 1;
const DAYS_INSIDE_RETENTION = RETENTION_DAYS - 1;
const LAUF = "cookie-protokoll";
const EINE_MINUTE_MS = 60_000;
const EIN_TAG_MS = 86_400_000;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_SERVER_ERROR = 500;

const alsText = (abweichung) => JSON.stringify({ ...VALID, ...abweichung });

const GESPEICHERT = [
  { fall: "Beacon als Text", anfrage: {}, zeile: ZEILE },
  { fall: "JSON", anfrage: { contentType: JSON_TYP }, zeile: ZEILE },
  { fall: "hoechste erlaubte Version 999", anfrage: { body: alsText({ version: 999 }) }, zeile: { ...ZEILE, version: 999 } },
  { fall: "unbekanntes Zusatzfeld", anfrage: { body: alsText({ extra: "x" }) }, zeile: ZEILE },
  { fall: "Origin mit http und Port", anfrage: { origin: "http://localhost:4321" }, zeile: { ...ZEILE, site: "localhost:4321" } },
];

const KEIN_DATENSATZ = ["", "kein json", "{kaputt", "null", "0", "5", "7", "true", "[]", JSON.stringify([VALID])];
const KEINE_KENNUNG = ["nicht-uuid", "abc", CONSENT_ID.toUpperCase(), null, 5, [CONSENT_ID], {}];
const KEINE_VERSION = [0, 1.5, 1000, "1", null, [1]];
const KEINE_SEITE = [undefined, "", "null", "file:///etc/passwd"];

const ABGELEHNT = [
  ...KEIN_DATENSATZ.map((body) => ({ fall: `Body ${JSON.stringify(body)}`, anfrage: { body } })),
  ...KEINE_KENNUNG.map((id) => ({ fall: `id ${JSON.stringify(id)}`, anfrage: { body: alsText({ id }) } })),
  ...KEINE_VERSION.map((version) => ({ fall: `version ${JSON.stringify(version)}`, anfrage: { body: alsText({ version }) } })),
  { fall: "version unendlich", anfrage: { body: alsText({}).replace('"version":1', '"version":1e999') } },
  { fall: "statistics als Text", anfrage: { body: alsText({ statistics: "true" }) } },
  { fall: "statistics als Text in JSON", anfrage: { body: alsText({ statistics: "true" }), contentType: JSON_TYP } },
  { fall: "statistics fehlt", anfrage: { body: alsText({ statistics: undefined }) } },
  { fall: "marketing als Zahl", anfrage: { body: alsText({ marketing: 1 }) } },
  ...KEINE_SEITE.map((origin) => ({ fall: `Origin ${JSON.stringify(origin)}`, anfrage: { origin } })),
];

const anfrageMit = (abweichung) => ({ body: alsText({}), origin: SITE_ORIGIN, ...abweichung });

test("Cookie-Einwilligung: eine gueltige Entscheidung -> 204 ohne Body und genau eine Zeile mit dem Host der Seite", async () => {
  await mitCookieProtokoll(async ({ db, sende, zeilen }) => {
    for (const { fall, anfrage, zeile } of GESPEICHERT) {
      const antwort = await sende(anfrageMit(anfrage));
      assert.equal(antwort.status, HTTP_NO_CONTENT, fall);
      assert.equal(await antwort.text(), "", fall);
      assert.deepEqual(await zeilen(), [zeile], fall);
      await db.query("DELETE FROM cookie_consent_log");
    }
  });
});

test("Cookie-Einwilligung: ungueltige Angaben -> 400 invalid_consent_record, nichts wird als Einwilligung gespeichert", async () => {
  await mitCookieProtokoll(async ({ sende, zeilen }) => {
    for (const { fall, anfrage } of ABGELEHNT) {
      const antwort = await sende(anfrageMit(anfrage));
      assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
      assert.deepEqual(await antwort.json(), { error: "invalid_consent_record" }, fall);
      assert.deepEqual(await zeilen(), [], fall);
    }
  });
});

test("Cookie-Einwilligung: die Website auf der anderen Adresse kann lesen, ob die Entscheidung gespeichert wurde", async () => {
  await mitCookieProtokoll(async ({ sende }) => {
    const antwort = await sende(anfrageMit({}));
    assert.equal(antwort.headers.get("access-control-allow-origin"), "*");
  });
});

test("Cookie-Einwilligung: Riesen-Body -> 413, nichts geschrieben", async () => {
  await mitCookieProtokoll(async ({ sende, zeilen }) => {
    const antwort = await sende(anfrageMit({ body: "x".repeat(OVERSIZED_BODY_BYTES) }));
    assert.equal(antwort.status, HTTP_PAYLOAD_TOO_LARGE);
    assert.deepEqual(await zeilen(), []);
  });
});

test("Cookie-Einwilligung: ein Widerruf ist eine neue Zeile, die fruehere Entscheidung bleibt belegt", async () => {
  await mitCookieProtokoll(async ({ sende, zeilen }) => {
    await sende(anfrageMit({ body: alsText({ statistics: true, marketing: true }) }));
    await sende(anfrageMit({ body: alsText({ statistics: false, marketing: false }) }));
    assert.deepEqual(await zeilen(), [
      { ...ZEILE, statistics: true, marketing: true },
      { ...ZEILE, statistics: false, marketing: false },
    ]);
  });
});

test("Cookie-Einwilligung: das Protokoll hat keine Spalte, die eine Person erkennbar macht", async () => {
  const { db } = await makePgTestStore();
  const { rows } = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'cookie_consent_log'`,
  );
  const spalten = rows.map((zeile) => zeile.column_name);
  assert.ok(spalten.includes("consent_id"), "die Tabelle cookie_consent_log fehlt");
  for (const verboten of ["ip", "user_agent", "tenant_id", "sub", "email"])
    assert.ok(!spalten.includes(verboten), `Datenminimierung: Spalte ${verboten} darf es nicht geben`);
});

const schreibenScheitert = (runner) => ({
  withClient: (fn) =>
    runner.withClient((client) =>
      fn({
        query: (text, parameter) =>
          text.includes("INSERT INTO cookie_consent_log")
            ? Promise.reject(new Error("db weg: geheime Details"))
            : client.query(text, parameter),
      }),
    ),
});

test("Cookie-Einwilligung: Schreibfehler -> 500 internal_error ohne Fehlerdetail", async (t) => {
  t.mock.method(console, "error", () => {});
  await mitCookieProtokoll(
    async ({ sende }) => {
      const antwort = await sende(anfrageMit({}));
      assert.equal(antwort.status, HTTP_SERVER_ERROR);
      assert.deepEqual(await antwort.json(), { error: "internal_error" });
    },
    { laeuferUmhuellen: schreibenScheitert },
  );
});

const zeileMitAlter = (db, tage) =>
  db.query(
    `INSERT INTO cookie_consent_log (at, consent_id, version, statistics, marketing, site)
     VALUES (now() - make_interval(days => $1), $2, 1, false, false, 'sundartha.com')`,
    [tage, CONSENT_ID],
  );

async function alterDerZeilen(db) {
  const { rows } = await db.query(
    `SELECT extract(day FROM now() - at)::int AS tage FROM cookie_consent_log ORDER BY at`,
  );
  return rows.map(({ tage }) => tage);
}

test("Cookie-Einwilligung: der geplante Lauf loescht nur Zeilen, die aelter als 1095 Tage sind", async (t) => {
  t.mock.method(console, "log", () => {});
  const { store, db, runner } = await makePgTestStore();
  await zeileMitAlter(db, DAYS_OVER_RETENTION);
  await zeileMitAlter(db, DAYS_INSIDE_RETENTION);
  const { zeitplaeneAnmelden } = await websiteDienst({ store, runner });
  await zeitplaeneAnmelden();
  await starteGeplantenLauf(LAUF);
  assert.deepEqual(await alterDerZeilen(db), [DAYS_INSIDE_RETENTION]);
});

test("Cookie-Einwilligung: das Log nennt die Zahl der geloeschten Zeilen, und ein Lauf ohne Abgelaufenes schreibt nichts", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const { store, db, runner } = await makePgTestStore();
  await zeileMitAlter(db, DAYS_OVER_RETENTION);
  await zeileMitAlter(db, DAYS_OVER_RETENTION);
  const { zeitplaeneAnmelden } = await websiteDienst({ store, runner });
  await zeitplaeneAnmelden();

  await starteGeplantenLauf(LAUF);
  await starteGeplantenLauf(LAUF);

  const zeilen = log.mock.calls.map(({ arguments: [zeile] }) => String(zeile));
  assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("[cookie-consent]")), ["[cookie-consent] 2 Protokollzeilen nach Fristablauf geloescht"]);
});

test("Cookie-Einwilligung: laufen zwei Server, raeumt nur einer von ihnen das Protokoll auf, und zwar einmal am Tag und nicht beim Start", async (t) => {
  t.mock.method(console, "log", () => {});
  const { store, db, runner } = await makePgTestStore();
  await zeileMitAlter(db, DAYS_OVER_RETENTION);
  const clock = neueUhr();
  const { queue, weitereQueue } = await pgBossUmgebung(t, { clock });
  let laeufe = 0;
  const nurDasCookieProtokoll = (warteschlange) => ({
    plane: async (name, intervallMs, { lauf, beiFehler }) => {
      if (name !== LAUF) return;
      const gezaehlt = () => {
        laeufe += 1;
        return lauf();
      };
      await warteschlange.plane(name, intervallMs, { lauf: gezaehlt, beiFehler });
    },
  });
  for (const warteschlange of [queue, weitereQueue()]) {
    const { zeitplaeneAnmelden } = await websiteDienst({ store, runner, zeitplan: nurDasCookieProtokoll(warteschlange) });
    await zeitplaeneAnmelden();
  }
  const stand = async () => {
    await bisDatenbankRuhig(runner);
    return { laeufe, zeilen: await alterDerZeilen(db) };
  };
  const bisKurzVorMitternacht = async () => {
    await clock.setTime(Math.ceil(clock.now() / EIN_TAG_MS) * EIN_TAG_MS - 2 * EINE_MINUTE_MS);
    await clock.tick(EINE_MINUTE_MS);
  };
  assert.deepEqual(await stand(), { laeufe: 0, zeilen: [DAYS_OVER_RETENTION] }, "nach dem Start beider Server");

  await bisKurzVorMitternacht();
  assert.deepEqual(await stand(), { laeufe: 0, zeilen: [DAYS_OVER_RETENTION] }, "kurz vor Mitternacht");
  await clock.tick(2 * EINE_MINUTE_MS);
  assert.deepEqual(await stand(), { laeufe: 1, zeilen: [] }, "nach Mitternacht");

  await bisKurzVorMitternacht();
  assert.equal((await stand()).laeufe, 1, "kurz vor der naechsten Mitternacht");
  await clock.tick(2 * EINE_MINUTE_MS);
  assert.equal((await stand()).laeufe, 2, "nach der naechsten Mitternacht");
});
