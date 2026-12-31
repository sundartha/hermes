import { appendFileSync, readFileSync } from "node:fs";

import { stelleUhr } from "./gestellte-uhr.js";
import { produktionAntwort } from "./produktion-soll.js";

const { TEST_JOBS_DATEI, TEST_GITHUB, TEST_LAUF_TOKEN, TEST_PRODUKTION, TEST_ANFRAGEN_DATEI, TEST_GRAFANA, TEST_JETZT_MS, TEST_KOMMENTARE_DATEI } = process.env;
const GITHUB = "https://api.github.com";
const JOBS_DES_LAUFS = /^https:\/\/api\.github\.com\/repos\/sundartha\/hermes\/actions\/runs\/4711(\/attempts\/1)?\/jobs$/;
const KOMMENTARE = /^https:\/\/api\.github\.com\/repos\/sundartha\/hermes\/issues\/(\d+)\/comments$/;
const antworte = (inhalt, status) => new Response(JSON.stringify(inhalt), { status });

function githubAntwort({ origin, pathname }, { method, headers, body }) {
  if (TEST_GITHUB === "nicht erreichbar") throw new TypeError("fetch failed");
  if (TEST_GITHUB === "gestört") return antworte({ message: "Server Error" }, 500);
  if (new Headers(headers).get("authorization") !== `Bearer ${TEST_LAUF_TOKEN}`) return antworte({ message: "Bad credentials" }, 401);
  const [, issue] = KOMMENTARE.exec(origin + pathname) ?? [];
  if (issue !== undefined && method === "POST" && TEST_KOMMENTARE_DATEI !== undefined) {
    appendFileSync(TEST_KOMMENTARE_DATEI, `${JSON.stringify({ issue: Number(issue), text: JSON.parse(body).body })}\n`);
    return antworte({ id: 1 }, 201);
  }
  if (!JOBS_DES_LAUFS.test(origin + pathname)) return antworte({ message: "Not Found" }, 404);
  return antworte(JSON.parse(readFileSync(TEST_JOBS_DATEI, "utf8")), 200);
}

if (TEST_JETZT_MS) stelleUhr(Number(TEST_JETZT_MS));
const echtesFetch = globalThis.fetch;

globalThis.fetch = async (adresse, optionen = {}) => {
  const { method = "GET", headers, body } = optionen;
  appendFileSync(TEST_ANFRAGEN_DATEI, `${method} ${adresse}\n`);
  const ziel = new URL(adresse);
  if (ziel.origin === TEST_GRAFANA) return echtesFetch(adresse, optionen);
  return ziel.origin === GITHUB ? githubAntwort(ziel, { method, headers, body }) : produktionAntwort(ziel, { headers, faelle: JSON.parse(TEST_PRODUKTION) });
};
