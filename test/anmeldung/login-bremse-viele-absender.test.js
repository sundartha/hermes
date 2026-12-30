import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { uhrStellen } from "../helpers/test-uhr.js";

const ZEITGRENZE_MS = 120_000;
const ZEITPUNKT = "2026-03-02T10:00:00.000Z";
const HTTP_FOUND = 302;
const ANZAHL_ABSENDER = 200;
const LOGIN_PFAD = "/auth/login";
const UMGEBUNG = {
  SESSION_SECRET: "login-bremse-viele-absender-geheimnis-mind-32-zeichen",
  OIDC_CLIENT_ID: "login-bremse-client",
  OIDC_CLIENT_SECRET: "login-bremse-client-geheimnis",
  LOGIN_RATE_LIMIT_PER_MIN: "10",
};

function absender(index) {
  const netz = index < 100 ? "198.51.100" : "203.0.113";
  return `${netz}.${(index % 100) + 1}`;
}

async function abruf(prozess, von) {
  const antwort = await abrufMitFrist(`${prozess.localUrl}${LOGIN_PFAD}`, {
    redirect: "manual",
    headers: { "x-forwarded-for": von },
  });
  await antwort.text();
  return antwort.status;
}

test(
  "Login-Bremse: 200 gleichzeitige Anmeldungen von 200 verschiedenen Absendern bekommen alle 302, keine 503",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (process.env.CI && !process.env[POSTGRES_VARIABLE]) {
      assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
    }
    const rolle = await echteDatenbankMitRolle(t);
    if (!rolle) return;
    const { a } = await zweiProzesseAnAdresse(t, rolle.adresse, UMGEBUNG);
    await uhrStellen(a, ZEITPUNKT);
    assert.equal(await abruf(a, "192.0.2.1"), HTTP_FOUND, "Positiv-Kontrolle: /auth/login leitet um");
    const stati = await Promise.all(
      Array.from({ length: ANZAHL_ABSENDER }, (_, index) => abruf(a, absender(index))),
    );
    const verteilung = {};
    for (const status of stati) verteilung[status] = (verteilung[status] ?? 0) + 1;
    assert.deepEqual(verteilung, { [HTTP_FOUND]: ANZAHL_ABSENDER });
  },
);
