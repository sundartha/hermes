import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { nowSeconds } from "../helpers.js";
import { fuehreLastlaufAus } from "../../scripts/last/lauf.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { starteLokaleUmgebung } from "../../scripts/last/umgebung.mjs";
import { baueWebhooks, fremderSigner, signerAusPem } from "../../scripts/last/webhooks.mjs";

const K6_ATTRAPPE = fileURLToPath(new URL("../helpers/k6-attrappe-signaturablage.mjs", import.meta.url));
const LOKAL = ["http://localhost:3999"];
const MS_JE_SEKUNDE = 1000;
const START_MS = 1_800_000_000_000;
const START_S = START_MS / MS_JE_SEKUNDE;
const UEBER_REPLAY_FENSTER_S = 301;
const UEBER_REPLAY_FENSTER_MS = UEBER_REPLAY_FENSTER_S * MS_JE_SEKUNDE;
const WEBHOOKS_IM_TEST = 3;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const STRESS_STUFEN = 9;
const POSTGRES_TESTFRIST = { timeout: 180_000 };
const SCHLUESSEL = crypto.generateKeyPairSync("ed25519");
const PEM = SCHLUESSEL.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STAGING_UMGEBUNG = Object.freeze({
  ART: "stress",
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_TEST_TOKEN: "test-token-nur-im-test",
  STAGING_TELNYX_PRIVATE_KEY: PEM,
  GITHUB_SHA: COMMIT,
  STAGING_METRIK_URL: "https://metriken.example.invalid",
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
});

const gut = (werte = {}) => ({ fehlerquoteProzent: 0.2, verloreneAnrufe: 0, wartezeitSekunden: 1, routen: [{ name: "r", istMs: 1, budgetMs: 2 }], ...werte });
const nurFehlerquoteRot = () => gut({ fehlerquoteProzent: 0.6 });

function signiertMit(oeffentlicherSchluessel) {
  return ({ koerper, kopf }) =>
    crypto.verify(null, Buffer.from(`${kopf["telnyx-timestamp"]}|${koerper}`), oeffentlicherSchluessel, Buffer.from(kopf["telnyx-signature-ed25519"], "base64"));
}

function signiereMitTestschluessel(zeitpunktS) {
  return {
    gueltig: baueWebhooks(signerAusPem(PEM), WEBHOOKS_IM_TEST, zeitpunktS),
    ungueltig: baueWebhooks(fremderSigner(), WEBHOOKS_IM_TEST, zeitpunktS),
  };
}

function bisherigeLaeufe(ablage) {
  return readdirSync(ablage).filter((name) => name.startsWith("konfiguration-")).length;
}

async function k6Konfigurationen(ablage) {
  const namen = (await readdir(ablage)).filter((name) => name.startsWith("konfiguration-")).sort();
  const texte = await Promise.all(namen.map((name) => readFile(join(ablage, name), "utf8")));
  return texte.map((text) => ({ text, konfiguration: JSON.parse(text) }));
}

async function mitAblage(arbeit) {
  const ablage = await mkdtemp(join(tmpdir(), "hermes-frische-signaturen-"));
  try {
    return await arbeit(ablage);
  } finally {
    await rm(ablage, { recursive: true, force: true });
  }
}

function zeitstempel(konfiguration) {
  assert.ok(konfiguration.webhooks, "k6 bekommt Webhooks in der Konfiguration");
  const { gueltig, ungueltig } = konfiguration.webhooks;
  return [...gueltig, ...ungueltig].map((webhook) => webhook.kopf["telnyx-timestamp"]);
}

function pruefeSignaturen(konfiguration, oeffentlicherSchluessel) {
  const { gueltig, ungueltig } = konfiguration.webhooks;
  const gueltigSigniert = signiertMit(oeffentlicherSchluessel);
  assert.ok(gueltig.length > 0 && gueltig.every(gueltigSigniert), "jeder gueltige Webhook ist mit dem Schluessel der Umgebung signiert");
  assert.ok(ungueltig.length > 0 && ungueltig.every((webhook) => !gueltigSigniert(webhook)), "kein ungueltiger Webhook ist mit dem Schluessel der Umgebung gueltig signiert");
}

async function lokalerLauf(ablage, ergebnisse) {
  const uhr = { vorlaufMs: 0 };
  const jetztMs = () => START_MS + uhr.vorlaufMs + bisherigeLaeufe(ablage) * UEBER_REPLAY_FENSTER_MS;
  const starte = async () => {
    const beimStartS = Math.floor(jetztMs() / MS_JE_SEKUNDE);
    uhr.vorlaufMs = UEBER_REPLAY_FENSTER_MS;
    return {
      ziele: LOKAL,
      konfiguration: { ablage, ergebnisse, webhooks: signiereMitTestschluessel(beimStartS) },
      signiereWebhooks: signiereMitTestschluessel,
      schliessen: async () => undefined,
    };
  };
  const lauf = await fuehreLastlaufAus({ k6Befehl: [process.execPath, K6_ATTRAPPE], starte, jetztMs });
  return { lauf, aufrufe: await k6Konfigurationen(ablage) };
}

test("Lastlauf frisch signiert: die Wiederholung 301 s spaeter traegt den Zeitstempel ihres eigenen k6-Aufrufs, nicht den des ersten", async () => {
  await mitAblage(async (ablage) => {
    const { lauf, aufrufe } = await lokalerLauf(ablage, [nurFehlerquoteRot(), gut()]);
    assert.notEqual(lauf.ersterLauf, undefined);
    assert.equal(aufrufe.length, 2);
    const ersterAufrufS = START_S + UEBER_REPLAY_FENSTER_S;
    const zweiterAufrufS = ersterAufrufS + UEBER_REPLAY_FENSTER_S;
    const [erster, zweiter] = aufrufe.map(({ konfiguration }) => konfiguration);
    assert.ok(
      zeitstempel(erster).every((wert) => wert === String(ersterAufrufS)),
      `erster k6-Aufruf: alle Webhooks mit telnyx-timestamp ${ersterAufrufS}, war ${[...new Set(zeitstempel(erster))]}`,
    );
    assert.ok(
      zeitstempel(zweiter).every((wert) => wert === String(zweiterAufrufS)),
      `zweiter k6-Aufruf: alle Webhooks mit telnyx-timestamp ${zweiterAufrufS}, war ${[...new Set(zeitstempel(zweiter))]}`,
    );
    pruefeSignaturen(erster, SCHLUESSEL.publicKey);
    pruefeSignaturen(zweiter, SCHLUESSEL.publicKey);
    for (const { text } of aufrufe) assert.ok(!text.includes("PRIVATE KEY"), "die k6-Konfiguration enthaelt keinen privaten Schluessel");
  });
});

test("Lastlauf frisch signiert: ohne Wiederholung traegt der eine k6-Aufruf den Zeitstempel dieses Aufrufs, nicht den vom Start der Umgebung", async () => {
  await mitAblage(async (ablage) => {
    const { lauf, aufrufe } = await lokalerLauf(ablage, [gut()]);
    assert.equal(lauf.ersterLauf, undefined);
    assert.equal(aufrufe.length, 1);
    const [{ konfiguration, text }] = aufrufe;
    const aufrufS = START_S + UEBER_REPLAY_FENSTER_S;
    assert.ok(
      zeitstempel(konfiguration).every((wert) => wert === String(aufrufS)),
      `k6-Aufruf: alle Webhooks mit telnyx-timestamp ${aufrufS} statt ${START_S} vom Start der Umgebung, war ${[...new Set(zeitstempel(konfiguration))]}`,
    );
    pruefeSignaturen(konfiguration, SCHLUESSEL.publicKey);
    assert.ok(!text.includes("PRIVATE KEY"), "die k6-Konfiguration enthaelt keinen privaten Schluessel");
  });
});

function stagingStressAufbau() {
  const k6 = [];
  const abfrage = async (url) => {
    const adresse = new URL(url);
    if (adresse.origin === STAGING_UMGEBUNG.STAGING_METRIK_URL) {
      return new Response(JSON.stringify({ status: "success", data: { result: [{ value: [0, "0"] }] } }), { status: HTTP_OK });
    }
    if (adresse.pathname === "/healthz") return new Response(JSON.stringify({ commit: COMMIT }), { status: HTTP_OK });
    return new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } });
  };
  const fuehreAus = async (befehl, konfiguration) => {
    k6.push(JSON.stringify(konfiguration));
    return gut({ fehlerquoteProzent: 0.1 });
  };
  const jetztMs = () => START_MS + k6.length * UEBER_REPLAY_FENSTER_MS;
  return { k6, optionen: { umgebung: STAGING_UMGEBUNG, abfrage, fuehreAus, k6Befehl: ["k6"], jetztMs } };
}

test("Staging-Stresslauf frisch signiert: jede Stufe traegt Webhooks mit dem Zeitstempel ihres eigenen k6-Aufrufs", async () => {
  const { k6, optionen } = stagingStressAufbau();
  await fuehreStagingLastlaufAus(optionen);
  assert.equal(k6.length, STRESS_STUFEN);
  k6.forEach((text, stufe) => {
    const konfiguration = JSON.parse(text);
    const erwartetS = START_S + stufe * UEBER_REPLAY_FENSTER_S;
    assert.ok(
      zeitstempel(konfiguration).every((wert) => wert === String(erwartetS)),
      `Stufe ${stufe + 1}: alle Webhooks mit telnyx-timestamp ${erwartetS}, war ${[...new Set(zeitstempel(konfiguration))]}`,
    );
    pruefeSignaturen(konfiguration, SCHLUESSEL.publicKey);
    assert.ok(!text.includes("PRIVATE KEY"), `Stufe ${stufe + 1}: die k6-Konfiguration enthaelt keinen privaten Schluessel`);
    assert.ok(!text.includes(PEM.trim()), `Stufe ${stufe + 1}: die k6-Konfiguration enthaelt nicht den Staging-Schluessel`);
  });
});

test(
  "Lastlauf frisch signiert, echter Weg: die echte Umgebung nimmt frisch signierte Webhooks an, lehnt falsch signierte ab und die Wiederholung signiert mit der verschobenen Uhr",
  POSTGRES_TESTFRIST,
  async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    await mitAblage(async (ablage) => {
      const uhrwerte = [];
      const jetztMs = () => {
        const lauf = bisherigeLaeufe(ablage);
        const ms = nowSeconds() * MS_JE_SEKUNDE + (lauf >= 1 ? UEBER_REPLAY_FENSTER_MS : 0);
        uhrwerte.push({ lauf, sekunden: String(Math.floor(ms / MS_JE_SEKUNDE)) });
        return ms;
      };
      const gestartet = [];
      const starte = async (optionen) => {
        const umgebung = await starteLokaleUmgebung({ ...optionen, signal: t.signal });
        gestartet.push(umgebung);
        const zusatz = { ablage, ergebnisse: [nurFehlerquoteRot(), gut()], sendeWebhooks: true };
        return { ...umgebung, konfiguration: { ...umgebung.konfiguration, ...zusatz } };
      };
      await fuehreLastlaufAus({ k6Befehl: [process.execPath, K6_ATTRAPPE], starte, jetztMs });
      const aufrufe = await k6Konfigurationen(ablage);
      assert.equal(aufrufe.length, 2);
      const status = JSON.parse(await readFile(join(ablage, "status-0.json"), "utf8"));
      assert.deepEqual(status, { gueltig: HTTP_OK, ungueltig: HTTP_FORBIDDEN }, "erster Aufruf: gueltig[0] angenommen, ungueltig[0] abgelehnt");
      const verschoben = new Set(uhrwerte.filter((wert) => wert.lauf === 1).map((wert) => wert.sekunden));
      const zweiter = aufrufe[1].konfiguration;
      assert.ok(
        verschoben.size > 0 && zeitstempel(zweiter).every((wert) => verschoben.has(wert)),
        `zweiter k6-Aufruf: alle Webhooks mit dem telnyx-timestamp der um ${UEBER_REPLAY_FENSTER_S} s verschobenen Uhr (${[...verschoben]}), war ${[...new Set(zeitstempel(zweiter))]}`,
      );
      for (const { text } of aufrufe) assert.ok(!text.includes("PRIVATE KEY"), "die k6-Konfiguration enthaelt keinen privaten Schluessel");
      assert.equal(gestartet.length, 1);
      assert.ok(!("webhooks" in gestartet[0].konfiguration), "starteLokaleUmgebung liefert keine fertig signierten konfiguration.webhooks");
    });
  },
);
