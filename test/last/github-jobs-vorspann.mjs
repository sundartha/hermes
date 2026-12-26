import { readFileSync } from "node:fs";

const { TEST_JOBS_DATEI, TEST_GITHUB, TEST_LAUF_TOKEN } = process.env;
const JOBS_DES_LAUFS = /^https:\/\/api\.github\.com\/repos\/sundartha\/hermes\/actions\/runs\/4711(\/attempts\/1)?\/jobs$/;
const antworte = (inhalt, status) => new Response(JSON.stringify(inhalt), { status });

globalThis.fetch = async (adresse, { headers } = {}) => {
  if (TEST_GITHUB === "nicht erreichbar") throw new TypeError("fetch failed");
  if (TEST_GITHUB === "gestört") return antworte({ message: "Server Error" }, 500);
  if (new Headers(headers).get("authorization") !== `Bearer ${TEST_LAUF_TOKEN}`) return antworte({ message: "Bad credentials" }, 401);
  const { origin, pathname } = new URL(adresse);
  if (!JOBS_DES_LAUFS.test(origin + pathname)) return antworte({ message: "Not Found" }, 404);
  return antworte(JSON.parse(readFileSync(TEST_JOBS_DATEI, "utf8")), 200);
};
