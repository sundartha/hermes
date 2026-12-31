import { appendFileSync } from "node:fs";

import { stelleUhr } from "../last/gestellte-uhr.js";

const { TEST_JETZT, TEST_ABGELEHNT, TEST_LAUF_TOKEN, TEST_GESENDET_DATEI } = process.env;
const ISSUES = "https://api.github.com/repos/sundartha/hermes/issues";
const antworte = (inhalt, status) => new Response(JSON.stringify(inhalt), { status });

stelleUhr(Date.parse(TEST_JETZT));

globalThis.fetch = async (adresse, { method = "GET", headers, body } = {}) => {
  const { origin, pathname } = new URL(adresse);
  if (new Headers(headers).get("authorization") !== `Bearer ${TEST_LAUF_TOKEN}`) return antworte({ message: "Bad credentials" }, 401);
  if (origin + pathname !== ISSUES) return antworte({ message: "Not Found" }, 404);
  if (method === TEST_ABGELEHNT) return antworte({ message: "Resource not accessible by integration" }, 403);
  if (method === "GET") return antworte([], 200);
  appendFileSync(TEST_GESENDET_DATEI, `${body}\n`);
  return antworte({ number: 1 }, 201);
};
