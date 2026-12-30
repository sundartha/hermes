import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { adresseOderUeberspringen, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { letzteZeilen } from "../gemeinsam/instanz-ausgabe.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import {
  beenden,
  prozessAnAdresse,
  zweiProzesseAnAdresse,
} from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { uhrStellen } from "../helpers/test-uhr.js";

const ZEITGRENZE_MS = 180_000;
const ZEITPUNKT = "2026-03-02T10:00:00.000Z";
const GRENZE = 10;
const HAELFTE = 5;
const FENSTER_MS = 60_000;
const HTTP_FOUND = 302;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_UNAVAILABLE = 503;
const GEZEIGTE_AUSGABEZEILEN = 15;
const RETRY_AFTER_MAX_S = 60;
const LOGIN_PFAD = "/auth/login";
const CALLBACK_PFAD = "/auth/callback";
const KOPF_ABSENDER = "x-forwarded-for";
const GESPERRT_KOERPER = { error: "too_many_requests" };
const GEHEIMNIS = "login-bremse-sitzungsgeheimnis-mind-32-zeichen";
const ANDERES_GEHEIMNIS = "login-bremse-anderes-geheimnis-mind-32-zeichen";
const ABGELAUFENE_ZEILEN = 5;
const ABGELAUFEN_VOR_MS = 2 * FENSTER_MS;
const ADRESSBEREICH = "203.0.113.";

const UMGEBUNG = {
  SESSION_SECRET: GEHEIMNIS,
  OIDC_CLIENT_ID: "login-bremse-client",
  OIDC_CLIENT_SECRET: "login-bremse-client-geheimnis",
  LOGIN_RATE_LIMIT_PER_MIN: String(GRENZE),
};

let letzteAdresse = 0;

function neueAdresse() {
  letzteAdresse += 1;
  return `${ADRESSBEREICH}${letzteAdresse}`;
}

async function prozessMitStehenderUhr(t, adresse, umgebung) {
  const prozess = await prozessAnAdresse(t, adresse, umgebung);
  await uhrStellen(prozess, ZEITPUNKT);
  return prozess;
}

async function zweiProzesseMitStehenderUhr(t, adresse) {
  const { a, b } = await zweiProzesseAnAdresse(t, adresse, UMGEBUNG);
  for (const prozess of [a, b]) await uhrStellen(prozess, ZEITPUNKT);
  return { a, b };
}

async function abrufAuchAbgewiesen(prozess, absender, pfad = LOGIN_PFAD) {
  const antwort = await abrufMitFrist(`${prozess.localUrl}${pfad}`, {
    redirect: "manual",
    headers: { [KOPF_ABSENDER]: absender },
  });
  const text = await antwort.text();
  return { status: antwort.status, headers: antwort.headers, text };
}

const anstehendeAusgabeGelesen = () => new Promise((fertig) => setImmediate(fertig));

async function abruf(prozess, absender, pfad) {
  const antwort = await abrufAuchAbgewiesen(prozess, absender, pfad);
  if (antwort.status === HTTP_UNAVAILABLE) {
    await anstehendeAusgabeGelesen();
    const ausgabe = letzteZeilen(prozess.stdout).slice(-GEZEIGTE_AUSGABEZEILEN);
    assert.fail(["Hermes hat die Anmeldung mit 503 abgewiesen, letzte Zeilen seiner Ausgabe:", ...ausgabe].join("\n"));
  }
  return antwort;
}

async function status(prozess, absender, pfad) {
  return (await abruf(prozess, absender, pfad)).status;
}

function statusAlle(orte, absender, pfad) {
  return Promise.all(orte.map((prozess) => status(prozess, absender, pfad)));
}

function mal(prozess, anzahl) {
  return Array.from({ length: anzahl }, () => prozess);
}

async function nacheinander(orte, absender, pfad) {
  const stati = [];
  for (const prozess of orte) stati.push(await status(prozess, absender, pfad));
  return stati;
}

const aufraeumen = [];
const datei = { after: (schritt) => aufraeumen.push(schritt) };
let sitzung;

before(
  async () => {
    if (!process.env[POSTGRES_VARIABLE]) {
      assert.ok(!process.env.CI, `${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
      return;
    }
    const { adresse } = await echteDatenbankMitRolle(datei);
    sitzung = { adresse, ...(await zweiProzesseMitStehenderUhr(datei, adresse)) };
    assert.deepEqual(
      await statusAlle([sitzung.a, sitzung.b], neueAdresse()),
      [HTTP_FOUND, HTTP_FOUND],
      "Positiv-Kontrolle: /auth/login muss für eine frische Adresse umleiten",
    );
  },
  { timeout: ZEITGRENZE_MS },
);

after(async () => {
  for (const schritt of aufraeumen.reverse()) await schritt();
});

function fall(name, arbeit) {
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!adresseOderUeberspringen(t)) return;
    await arbeit({ t, absender: neueAdresse() });
  });
}

function bremseZeilen(adresse) {
  return mitVerbindung(adresse, async (verbindung) => {
    const { rows } = await verbindung.query("SELECT t::text AS zeile FROM login_bremse t");
    return rows.map(({ zeile }) => zeile);
  });
}

function schluessel(adresse) {
  return mitVerbindung(adresse, async (verbindung) => {
    const { rows } = await verbindung.query("SELECT schluessel FROM login_bremse");
    return rows.map(({ schluessel: wert }) => wert);
  });
}

function fensterZuruecksetzen(adresse) {
  return mitVerbindung(adresse, (verbindung) =>
    verbindung.query("UPDATE login_bremse SET beginn_ms = beginn_ms - $1", [FENSTER_MS]),
  );
}

function abgelaufeneZeilenAnlegen(adresse) {
  return mitVerbindung(adresse, (verbindung) =>
    verbindung.query(
      `INSERT INTO login_bremse (schluessel, anzahl, beginn_ms)
       SELECT 'abgelaufen-' || n, $1, $2
       FROM generate_series(1, $3) AS n`,
      [GRENZE - 1, Date.parse(ZEITPUNKT) - ABGELAUFEN_VOR_MS, ABGELAUFENE_ZEILEN],
    ),
  );
}

async function ohneBremsentabelle(adresse, arbeit) {
  const umbenennen = (von, nach) =>
    mitVerbindung(adresse, (verbindung) => verbindung.query(`ALTER TABLE ${von} RENAME TO ${nach}`));
  await umbenennen("login_bremse", "login_bremse_weg");
  try {
    await arbeit();
  } finally {
    await umbenennen("login_bremse_weg", "login_bremse");
  }
}

function darstellungen(wert) {
  return [wert.toString("hex"), wert.toString("base64"), wert.toString("base64url")];
}

function verbotene(absender, geheimnis) {
  const roh = createHash("sha256").update(absender).digest();
  const mac = createHmac("sha256", geheimnis).update(absender).digest();
  return [absender, ...darstellungen(roh), ...darstellungen(mac)];
}

async function bisZurGrenze(absender) {
  const stati = await nacheinander(
    [...mal(sitzung.a, HAELFTE), ...mal(sitzung.b, HAELFTE)],
    absender,
  );
  assert.deepEqual(stati, Array(GRENZE).fill(HTTP_FOUND), "die ersten 10 Anfragen laufen durch");
}

fall(
  "Login-Bremse: 5 Anfragen an A und 5 an B laufen durch, die 11. wird an beiden Prozessen mit 429 abgelehnt",
  async ({ absender }) => {
    await bisZurGrenze(absender);
    for (const prozess of [sitzung.a, sitzung.b]) {
      const antwort = await abruf(prozess, absender);
      assert.equal(antwort.status, HTTP_TOO_MANY, "die 11. Anfrage wird gesperrt");
      assert.deepEqual(JSON.parse(antwort.text), GESPERRT_KOERPER);
      const retryAfter = antwort.headers.get("retry-after");
      assert.match(retryAfter, /^\d+$/, "Retry-After ist eine ganze Zahl");
      assert.ok(
        Number(retryAfter) >= 1 && Number(retryAfter) <= RETRY_AFTER_MAX_S,
        `Retry-After liegt zwischen 1 und 60, war ${retryAfter}`,
      );
    }
  },
);

fall(
  "Login-Bremse: ist eine Adresse über 5+5 gesperrt, bleibt eine andere Adresse an A und B frei",
  async ({ absender }) => {
    await bisZurGrenze(absender);
    assert.equal(await status(sitzung.a, absender), HTTP_TOO_MANY);
    assert.deepEqual(await statusAlle([sitzung.a, sitzung.b], neueAdresse()), [
      HTTP_FOUND,
      HTTP_FOUND,
    ]);
  },
);

fall(
  "Login-Bremse: nach Ablauf des Fensters beginnt der Zähler bei 1 und lässt genau 10 Anfragen durch",
  async ({ absender }) => {
    await bisZurGrenze(absender);
    assert.equal(await status(sitzung.a, absender), HTTP_TOO_MANY);
    await fensterZuruecksetzen(sitzung.adresse);
    await bisZurGrenze(absender);
    assert.equal(await status(sitzung.a, absender), HTTP_TOO_MANY, "die 11. im neuen Fenster");
  },
);

fall(
  "Login-Bremse: 20 gleichzeitige Anfragen bei abgelaufenen Fremdzeilen ergeben genau 10 mal 302 und 10 mal 429",
  async ({ absender }) => {
    await abgelaufeneZeilenAnlegen(sitzung.adresse);
    const stati = await statusAlle(
      [...mal(sitzung.a, GRENZE), ...mal(sitzung.b, GRENZE)],
      absender,
    );
    assert.deepEqual(
      stati.filter((wert) => wert >= HTTP_SERVER_ERROR),
      [],
      "kein Status ab 500",
    );
    assert.equal(stati.filter((wert) => wert === HTTP_FOUND).length, GRENZE);
    assert.equal(stati.filter((wert) => wert === HTTP_TOO_MANY).length, GRENZE);
  },
);

fall(
  "Login-Bremse: die Tabelle enthält weder die Adresse noch deren SHA-256 oder HMAC mit dem Sitzungsgeheimnis, und ein anderes Geheimnis ergibt einen anderen Schlüssel",
  async ({ t, absender }) => {
    const anderesGeheimnis = await prozessMitStehenderUhr(t, sitzung.adresse, {
      ...UMGEBUNG,
      SESSION_SECRET: ANDERES_GEHEIMNIS,
    });
    for (const [prozess, geheimnis] of [
      [sitzung.a, GEHEIMNIS],
      [anderesGeheimnis, ANDERES_GEHEIMNIS],
    ]) {
      const vorher = await schluessel(sitzung.adresse);
      assert.equal(await status(prozess, absender), HTTP_FOUND);
      const neu = (await schluessel(sitzung.adresse)).filter((wert) => !vorher.includes(wert));
      assert.equal(neu.length, 1, "je Geheimnis entsteht ein eigener Schlüssel");
      const zeilen = (await bremseZeilen(sitzung.adresse)).join("\n");
      const treffer = verbotene(absender, geheimnis).filter((wert) => zeilen.includes(wert));
      assert.deepEqual(treffer, [], "geschützte Darstellung der Adresse in der Tabelle");
    }
  },
);

fall(
  "Login-Bremse: scheitert das Zählen, erreicht die Anfrage die Login-Route nicht",
  async ({ absender }) => {
    await ohneBremsentabelle(sitzung.adresse, async () => {
      const antwort = await abrufAuchAbgewiesen(sitzung.a, absender);
      assert.notEqual(antwort.status, HTTP_FOUND, "ohne Zähler kein Redirect zum Anbieter");
      const cookies = antwort.headers.getSetCookie().join("\n");
      assert.ok(!cookies.includes("pkce_verifier"), "kein Anmelde-Cookie ohne Zähler");
    });
    assert.equal(await status(sitzung.a, absender), HTTP_FOUND, "mit Zähler geht die Anmeldung wieder");
  },
);

fall(
  "Login-Bremse: Treffer zählen gemeinsam über alle Pfade unter /auth",
  async ({ absender }) => {
    await bisZurGrenze(absender);
    assert.equal(await status(sitzung.b, absender, CALLBACK_PFAD), HTTP_TOO_MANY);
    assert.equal(await status(sitzung.a, absender, CALLBACK_PFAD), HTTP_TOO_MANY);
  },
);

fall(
  "Login-Bremse: ein Neustart beider Prozesse im selben Fenster hebt die Sperre nicht auf",
  async ({ t, absender }) => {
    await bisZurGrenze(absender);
    await Promise.all([beenden(sitzung.a), beenden(sitzung.b)]);
    const neu = await zweiProzesseMitStehenderUhr(t, sitzung.adresse);
    assert.equal(await status(neu.a, absender), HTTP_TOO_MANY, "11. Anfrage an neues A");
    assert.equal(await status(neu.b, absender), HTTP_TOO_MANY, "12. Anfrage an neues B");
  },
);
