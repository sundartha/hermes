import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE } from "./bestand-welt.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const pfad = (name) => fileURLToPath(new URL(name, import.meta.url));
const STAGING_LAUF = pfad("../../scripts/last/staging.mjs");
const K6_ATTRAPPE = pfad("./k6-attrappe-gruen.mjs");
const VORSPANN = new URL("./staging-netz-vorspann.mjs", import.meta.url).href;
const MESSWERT = 37;
const OHNE_STAU = 0;
const PORT_OHNE_SERVER = 2;

async function starteMesswertServerNurIpv4(t) {
  const server = createServer((anfrage, antwort) => {
    const wert = anfrage.url.includes("hermes_eventloop") ? MESSWERT : OHNE_STAU;
    antwort.setHeader("content-type", "application/json");
    antwort.end(JSON.stringify({ status: "success", data: { result: [{ value: [0, String(wert)] }] } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server.address().port;
}

async function stresslauf(t, metrikPort) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-messwerte-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const kurveDatei = join(ordner, "kurve.json");
  const env = {
    PATH: process.env.PATH,
    ART: "stress",
    STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
    STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
    STAGING_ERSATZ_ADRESSE: "https://ersatz-last.example.invalid",
    STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
    STAGING_METRIK_URL: `http://metriken.example.invalid:${metrikPort}`,
    STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
    GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
    KURVE_DATEI: kurveDatei,
    TEST_STAGING_ADRESSE: STAGING_ADRESSE,
  };
  const lauf = await skriptLauf("Stresslauf gegen Staging", [process.execPath, "--import", VORSPANN, STAGING_LAUF, process.execPath, K6_ATTRAPPE], { env });
  return { status: lauf.status, abbruch: lauf.stderr.split("\n").filter((zeile) => zeile.includes("abgebrochen")), ausgabe: lauf.ausgabe, kurveDatei };
}

test("Stresslauf gegen Staging: ist die IPv6-Adresse der Messwerte nicht erreichbar, liest er den Messwert ueber die IPv4-Adresse", async (t) => {
  const { status, abbruch, ausgabe, kurveDatei } = await stresslauf(t, await starteMesswertServerNurIpv4(t));
  assert.deepEqual(abbruch, []);
  assert.equal(status, 0, ausgabe);
  const [ersteStufe] = JSON.parse(await readFile(kurveDatei, "utf8"));
  assert.equal(ersteStufe.eventloopP99Ms, MESSWERT);
});

test("Stresslauf gegen Staging: antwortet unter keiner Adresse der Messwerte ein Server, nennt der Abbruch den Fehlercode", async (t) => {
  const { status, abbruch } = await stresslauf(t, PORT_OHNE_SERVER);
  assert.deepEqual(abbruch, ["Staging-Lastlauf abgebrochen: metrik_nicht_erreichbar (ECONNREFUSED)"]);
  assert.equal(status, 1);
});
