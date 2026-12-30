import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";
import { prozessAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_FOUND = 302;
const HTTP_TOO_MANY = 429;
const HTTP_UNAVAILABLE = 503;
const GLEICHZEITIG = 500;
const SCHUB = 100;
const ZAEHL_FRIST_MS = 3_000;
const WARTEND = 480;
const ZAEHLER_MAX = 4;
const SOFORT_ABGEWIESEN = GLEICHZEITIG - ZAEHLER_MAX - WARTEND;
const GRENZE = 10;
const ABLAUF_ANFRAGEN = 36;
const BREMSFENSTER_MS = 60_000;
const LOGIN_PFAD = "/auth/login";
const ABSENDER = "198.51.100.1";
const GEHEIMNIS = "login-bremse-ausfall-geheimnis-mind-32-zeichen";
const UMGEBUNG = {
  SESSION_SECRET: GEHEIMNIS,
  OIDC_CLIENT_ID: "login-bremse-client",
  OIDC_CLIENT_SECRET: "login-bremse-client-geheimnis",
  LOGIN_RATE_LIMIT_PER_MIN: String(GRENZE),
};

async function abruf(prozess, absender) {
  const antwort = await abrufMitFrist(
    `${prozess.localUrl}${LOGIN_PFAD}`,
    { redirect: "manual", headers: { "x-forwarded-for": absender } },
  );
  const text = await antwort.text();
  return { status: antwort.status, headers: antwort.headers, text };
}

async function serverHatAllesAngenommen(prozess) {
  const antwort = await abrufMitFrist(`${prozess.localUrl}/healthz`);
  await antwort.text();
}

async function vieleAnfragenOeffnen(prozess) {
  const anfragen = [];
  while (anfragen.length < GLEICHZEITIG) {
    const schub = Array.from({ length: SCHUB }, () => abruf(prozess, ABSENDER));
    for (const anfrage of schub) anfrage.catch(() => {});
    anfragen.push(...schub);
    await serverHatAllesAngenommen(prozess);
  }
  return anfragen;
}

async function mitSitzung(t, arbeit) {
  if (process.env.CI && !process.env[POSTGRES_VARIABLE]) {
    assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
  }
  const rolle = await echteDatenbankMitRolle(t);
  if (!rolle) return;
  const a = await prozessAnAdresse(t, rolle.adresse, UMGEBUNG);
  const kontrolle = await abruf(a, "203.0.113.200");
  assert.equal(kontrolle.status, HTTP_FOUND, "Positiv-Kontrolle: /auth/login leitet um");
  const meldungen = { text: "" };
  const { stderr } = a.child;
  stderr.on("data", (stueck) => (meldungen.text += stueck.toString()));
  await arbeit({ adresse: rolle.adresse, a, meldungen, wartendeBis: wartendeBisIn(t, a) });
}

async function sperreSetzen(adresse) {
  const verbindung = await (async () => {
    const pg = await import("pg");
    const client = new pg.default.Client({ connectionString: adresse });
    await client.connect();
    return client;
  })();
  await verbindung.query("BEGIN");
  await verbindung.query("LOCK TABLE login_bremse IN ACCESS EXCLUSIVE MODE");
  return {
    async aufheben() {
      await verbindung.query("ROLLBACK");
      await verbindung.end();
    },
  };
}

function wartendeZaehlungen(adresse) {
  return mitVerbindung(adresse, async (verbindung) => {
    const { rows } = await verbindung.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%login_bremse%'",
    );
    return rows[0].n;
  });
}

const wartendeBisIn = (t, prozess) => async (adresse, ziel) => {
  const sperren = await sperrAenderungen(t, adresse);
  let gelesen = -1;
  await warteBis(t, { quellen: [sperren], kind: prozess.child, ausgabe: () => prozess.stdout }, async () => {
    await sperren.lesen();
    gelesen = await wartendeZaehlungen(adresse);
    return gelesen === ziel;
  });
  return gelesen;
};

function sofortigeAntworten(anfragen, anzahl) {
  const frueh = [];
  return new Promise((resolve, reject) => {
    for (const anfrage of anfragen) {
      anfrage.then((antwort) => {
        if (antwort.status !== HTTP_UNAVAILABLE) return;
        frueh.push(antwort);
        if (frueh.length === anzahl) resolve(frueh);
      }, reject);
    }
  });
}

function pruefeAbweisung(antwort) {
  assert.equal(antwort.status, HTTP_UNAVAILABLE);
  assert.equal(antwort.headers.get("retry-after"), "5");
  assert.deepEqual(JSON.parse(antwort.text), { error: "service unavailable" });
  const cookies = antwort.headers.getSetCookie().join("\n");
  assert.ok(!cookies.includes("pkce_verifier"));
}

async function zaehlfristAblaufenLassen(prozess, anfragen) {
  let offen = anfragen.length;
  for (const anfrage of anfragen) anfrage.finally(() => (offen -= 1)).catch(() => {});
  let vergangenMs = 0;
  await serverHatAllesAngenommen(prozess);
  while (offen > 0) {
    await uhrVorstellen(prozess, ZAEHL_FRIST_MS);
    vergangenMs += ZAEHL_FRIST_MS;
    await serverHatAllesAngenommen(prozess);
  }
  assert.ok(vergangenMs < BREMSFENSTER_MS, "Testaufbau: die Uhr hat das Bremsfenster verlassen, die folgenden Anfragen zählen neu");
}

test(
  "Login-Bremse: fehlt die Tabelle, antwortet /auth/login mit 503, Retry-After 5 und festem Text ohne Datenbankdetails",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a, meldungen }) => {
      await mitVerbindung(adresse, (verbindung) => verbindung.query("DROP TABLE login_bremse"));
      const antwort = await abruf(a, ABSENDER);
      pruefeAbweisung(antwort);
      assert.match(meldungen.text, /\[login-bremse\] .*login_bremse/);
      assert.ok(!/login_bremse|relation/i.test(antwort.text), "kein Tabellenname im Körper");
    }),
);

test(
  "Login-Bremse: bei gesperrter Tabelle nimmt die Bremse von 500 gleichzeitigen Anfragen 484 an und 16 bekommen sofort 503",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a, meldungen }) => {
      await uhrAnhalten(a);
      const sperre = await sperreSetzen(adresse);
      const anfragen = await vieleAnfragenOeffnen(a);
      const abgewiesen = await sofortigeAntworten(anfragen, SOFORT_ABGEWIESEN);
      await sperre.aufheben();
      abgewiesen.forEach(pruefeAbweisung);
      assert.match(meldungen.text, /\[login-bremse\] login-bremse: Warteschlange voll/);
      const rest = (await Promise.all(anfragen)).filter(
        (antwort) => antwort.status !== HTTP_UNAVAILABLE,
      );
      assert.equal(rest.length, ZAEHLER_MAX + WARTEND, "484 angenommen");
    }),
);

test(
  "Login-Bremse: nach Aufheben der Sperre bekommen die 484 angenommenen Anfragen 10 mal 302 und sonst 429, keinen Status ab 500",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a }) => {
      await uhrAnhalten(a);
      const sperre = await sperreSetzen(adresse);
      const anfragen = await vieleAnfragenOeffnen(a);
      await sofortigeAntworten(anfragen, SOFORT_ABGEWIESEN);
      await sperre.aufheben();
      const stati = (await Promise.all(anfragen))
        .map((antwort) => antwort.status)
        .filter((wert) => wert !== HTTP_UNAVAILABLE);
      assert.equal(stati.filter((wert) => wert === HTTP_FOUND).length, GRENZE);
      assert.equal(
        stati.filter((wert) => wert === HTTP_TOO_MANY).length,
        ZAEHLER_MAX + WARTEND - GRENZE,
      );
    }),
);

test(
  "Login-Bremse: zählt eine Anfrage länger als 3 Sekunden ohne Antwort der Datenbank, bekommt sie 503 mit Retry-After 5",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a, meldungen, wartendeBis }) => {
      await uhrAnhalten(a);
      const sperre = await sperreSetzen(adresse);
      try {
        let beantwortet = false;
        const anfrage = abruf(a, ABSENDER).finally(() => (beantwortet = true));
        await wartendeBis(adresse, 1);
        await uhrVorstellen(a, ZAEHL_FRIST_MS - 1);
        await serverHatAllesAngenommen(a);
        assert.equal(beantwortet, false, "vor Ablauf der 3 Sekunden ist die Anmeldung noch offen");
        await uhrVorstellen(a, 1);
        pruefeAbweisung(await anfrage);
      } finally {
        await sperre.aufheben();
      }
      assert.match(meldungen.text, /\[login-bremse\] login-bremse: Zaehlen ueberschreitet die Frist/);
    }),
);

test(
  "Login-Bremse: bei gesperrter Tabelle und voller Warteschlange zählen genau 4 Anfragen auf Verbindungen, und die Bremse belegt höchstens 4 der Portal-Verbindungen",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a, wartendeBis }) => {
      await uhrAnhalten(a);
      const sperre = await sperreSetzen(adresse);
      const anfragen = await vieleAnfragenOeffnen(a);
      await sofortigeAntworten(anfragen, SOFORT_ABGEWIESEN);
      assert.equal(await wartendeBis(adresse, ZAEHLER_MAX), ZAEHLER_MAX, "genau 4 belegen Verbindungen");
      const belegt = await mitVerbindung(adresse, async (verbindung) => {
        const { rows } = await verbindung.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE state <> 'idle' AND pid <> pg_backend_pid() AND datname = current_database()",
        );
        return rows[0].n;
      });
      await sperre.aufheben();
      await Promise.all(anfragen);
      assert.ok(belegt <= ZAEHLER_MAX + 1, `aktive Verbindungen ${belegt}`);
    }),
);

test(
  "Login-Bremse: abgelaufene wartende Anfragen zählen nach Aufheben der Sperre nicht mehr, sechs weitere Anfragen bekommen 302",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitSitzung(t, async ({ adresse, a, wartendeBis }) => {
      await uhrAnhalten(a);
      const sperre = await sperreSetzen(adresse);
      const anfragen = Array.from({ length: ABLAUF_ANFRAGEN }, () => abruf(a, ABSENDER));
      await wartendeBis(adresse, ZAEHLER_MAX);
      await zaehlfristAblaufenLassen(a, anfragen);
      const abgelaufen = await Promise.all(anfragen);
      abgelaufen.forEach(pruefeAbweisung);
      await sperre.aufheben();
      const folgende = [];
      for (let i = 0; i < GRENZE - ZAEHLER_MAX; i += 1) folgende.push(await abruf(a, ABSENDER));
      assert.deepEqual(
        folgende.map((antwort) => antwort.status),
        Array(GRENZE - ZAEHLER_MAX).fill(HTTP_FOUND),
      );
    }),
);
