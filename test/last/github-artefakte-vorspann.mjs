import { readFileSync } from "node:fs";
import { createServer } from "node:net";

import { lasseFristAblaufenFallsVerlangt } from "../gemeinsam/frist-im-kind.mjs";

const { TEST_ARTEFAKTE_DATEI, TEST_GITHUB, TEST_LAUF_TOKEN } = process.env;
const LISTE = "https://api.github.com/repos/sundartha/hermes/actions/artifacts";
const JE_SEITE = 30;
const antworte = (inhalt, status) => new Response(JSON.stringify(inhalt), { status });
const haengt = () =>
  new Promise(() => {
    createServer().listen(0, "127.0.0.1");
    lasseFristAblaufenFallsVerlangt(process.pid);
  });

globalThis.fetch = async (adresse, { headers } = {}) => {
  if (TEST_GITHUB === "hängt") return haengt();
  if (TEST_GITHUB === "nicht erreichbar") throw new TypeError("fetch failed");
  if (TEST_GITHUB === "gestört") return antworte({ message: "Server Error" }, 500);
  if (new Headers(headers).get("authorization") !== `Bearer ${TEST_LAUF_TOKEN}`) return antworte({ message: "Bad credentials" }, 401);
  const { origin, pathname, searchParams } = new URL(adresse);
  if (origin + pathname !== LISTE) return antworte({ message: "Not Found" }, 404);
  const gesucht = searchParams.get("name");
  const passend = JSON.parse(readFileSync(TEST_ARTEFAKTE_DATEI, "utf8")).map(({ artefakt }) => artefakt).filter(({ name }) => gesucht === null || name === gesucht);
  const jeSeite = Number(searchParams.get("per_page") ?? JE_SEITE);
  const anfang = (Number(searchParams.get("page") ?? 1) - 1) * jeSeite;
  return antworte({ total_count: passend.length, artifacts: passend.slice(anfang, anfang + jeSeite) }, 200);
};
