import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  EL_OUTBOUND_BOOT_ENV,
  OWNER_TEST_NUMBER,
  OWNER_TEST_REGISTRIERUNG,
  seedState,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { PROBE_ZUGANG_SCHLUESSEL as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { toolErrorText } from "../../src/mcp-tools.js";
import { anruferBauen } from "../../scripts/anruf-probe/anrufer.mjs";

const MODUL = fileURLToPath(new URL("../helpers/anruf-probe-anrufer-lokal.mjs", import.meta.url));
const STAGING = "https://hermes-staging-erpv.onrender.com";
const ZIEL = OWNER_TEST_NUMBER.e164;
const ZEITGRENZE_MS = 120_000;
const ERSTER_SCHLUESSEL = Object.freeze({ allowlist: "abo", reserve_erschoepft: "budget_tenant" });

const ABLEHNUNGSGRUENDE = Object.freeze([
  "frozen",
  "tenant_unbekannt",
  "kyc",
  "klammer_im_sprechtext",
  "keine_identitaet",
  "denylist",
  "format",
  "land",
  "stundenlimit",
  "ziel_limit",
  "abo",
  "allowlist",
  "billing_hold",
  "keine_tenant_nummer",
  "herkunft",
  "budget_tenant",
  "reserve_erschoepft",
  "reserve_ueber_rest",
  "minutes",
  "reserve_error",
  "ausgelastet",
  "gleichzeitig_limit",
  "gate_error",
]);
const FEHLERKENNUNGEN = Object.freeze([
  "upstream_invalid",
  "upstream_incomplete",
  "upstream_unreachable",
  "call_start_unconfirmed",
  "hop_timeout",
  "no_tenant_linked",
  "denial_unknown",
  "not_found",
  "not_permitted",
  "request_rejected",
  "too_many_requests",
  "call_start_rejected",
]);

const ablehnungstext = (reason) => toolErrorText({ reason });
const fehlertext = (code) => toolErrorText({ code });

function ohneAuftraggeberName() {
  return seedState({
    tenants: [{ id: "owner", status: "active" }],
    numbers: [
      vorspannSeedNummer({ tenantId: "owner", nummer: ZIEL, id: "num_owner_seed", registrierung: OWNER_TEST_REGISTRIERUNG }),
    ],
  });
}

async function mitStaging({ env = {} }, lauf) {
  const srv = await starteHermesAufPglite({
    env: { MULTI_TENANT: "true", HERMES_PROBE_TOKEN: TOKEN, ...EL_OUTBOUND_BOOT_ENV, ...env },
    seed: ohneAuftraggeberName(),
    ownerNumber: null,
  });
  try {
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

function anruferMit(basis, abfrage) {
  return anruferBauen({
    basis,
    token: TOKEN,
    ziel: ZIEL,
    sprache: "de",
    auftraggeber: "Probe GmbH",
    vorname: "Anna",
    abfrage,
  });
}

function probeStarten(lokaleBasis) {
  const env = {
    PATH: process.env.PATH,
    GITHUB_SHA: "d".repeat(40),
    STAGING_URL: STAGING,
    STAGING_PROBE_ZIEL: ZIEL,
    STAGING_PROBE_TOKEN: TOKEN,
    STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH",
    STAGING_PROBE_VORNAME: "Anna",
    SLACK_ALERT_URL: "http://127.0.0.1:1/x",
    PROBE_ANRUFER_MODUL: MODUL,
    PROBE_LOKALE_BASIS: lokaleBasis,
  };
  return new Promise((fertig) => {
    execFile("node", ["scripts/anruf-probe/probe.mjs"], { env }, (fehler, stdout, stderr) =>
      fertig({ code: fehler?.code ?? 0, ausgabe: `${stdout}${stderr}` }),
    );
  });
}

async function detailZu(content) {
  const rpc = { jsonrpc: "2.0", id: 1, result: { isError: true, content } };
  const anrufer = anruferMit(STAGING, async () => ({ ok: true, status: 200, text: async () => JSON.stringify(rpc) }));
  const fehler = await anrufer.anrufen({ ziel: ZIEL }).then(
    () => assert.fail("place_call hätte abgelehnt werden müssen"),
    (grund) => grund,
  );
  assert.equal(fehler.message, "mcp_place_call_fehlgeschlagen");
  return fehler.detail;
}

const detailZuText = (text) => detailZu([{ type: "text", text }]);

async function festeTextePruefen(schluesselliste, textZu) {
  for (const schluessel of schluesselliste) {
    assert.equal(await detailZuText(textZu(schluessel)), ERSTER_SCHLUESSEL[schluessel] ?? schluessel, schluessel);
  }
}

test("Probe: ohne Auftraggeber-Namen des Mandanten endet sie mit grund keine_identitaet, ohne Meldungstext, Token oder Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitStaging({}, async (srv) => {
    const { code, ausgabe } = await probeStarten(srv.localUrl);
    assert.equal(code, 1);
    assert.match(ausgabe, /^Probe rot: messung grund=mcp_place_call_fehlgeschlagen:keine_identitaet$/m);
    await srv.warteBis(t, () => /place_call_denied .*grund=keine_identitaet tenant=owner requestedBy=probe/.test(srv.stdout));
    const sichtbar = ausgabe
      .split("\n")
      .filter((zeile) => !zeile.startsWith("::add-mask::"))
      .join("\n");
    for (const verboten of [TOKEN, ZIEL, ablehnungstext("keine_identitaet")]) {
      assert.equal(sichtbar.includes(verboten), false);
    }
    assert.equal((await srv.leseSpeicher()).calls.length, 0);
  });
});

test("Probe-Anrufer: OUTBOUND_FROZEN ergibt bei englischer Anrufsprache den Grund frozen", async () => {
  await mitStaging({ env: { OUTBOUND_FROZEN: "true" } }, async (srv) => {
    const antworten = [];
    const anrufer = anruferMit(srv.localUrl, async (url, optionen) => {
      const anfrage = JSON.parse(optionen.body);
      anfrage.params.arguments.language = "en";
      const antwort = await abrufMitFrist(url, { ...optionen, body: JSON.stringify(anfrage) });
      antworten.push(await antwort.clone().text());
      return antwort;
    });
    await assert.rejects(anrufer.anrufen({ ziel: ZIEL }), (fehler) => {
      assert.equal(fehler.message, "mcp_place_call_fehlgeschlagen");
      assert.equal(fehler.detail, "frozen");
      return true;
    });
    assert.ok(antworten[0].includes(ablehnungstext("frozen")));
    assert.equal((await srv.leseSpeicher()).calls.length, 0);
  });
});

test("Probe-Anrufer: jeder feste englische Ablehnungstext ergibt seinen Schlüssel", async () => {
  await festeTextePruefen(ABLEHNUNGSGRUENDE, ablehnungstext);
});

test("Probe-Anrufer: jeder feste englische Fehlertext ergibt seinen Schlüssel", async () => {
  await festeTextePruefen(FEHLERKENNUNGEN, fehlertext);
});

test("Probe-Anrufer: bei gleichlautenden Texten gilt der erste Schlüssel", async () => {
  assert.equal(ablehnungstext("allowlist"), ablehnungstext("abo"));
  assert.equal(await detailZuText(ablehnungstext("allowlist")), "abo");
  assert.equal(ablehnungstext("reserve_erschoepft"), ablehnungstext("budget_tenant"));
  assert.equal(await detailZuText(ablehnungstext("reserve_erschoepft")), "budget_tenant");
});

test("Probe-Anrufer: nur der ganze Text zählt, sonst bleiben Stichwortklasse oder unklar", async () => {
  const stundenlimit = ablehnungstext("stundenlimit");
  const frozen = ablehnungstext("frozen");
  assert.equal(await detailZuText(stundenlimit), "stundenlimit");
  assert.equal(await detailZuText(`${stundenlimit} Zusatz`), "limit_erreicht");
  assert.equal(await detailZuText(`${frozen} Zusatz`), "unklar");
  assert.equal(await detailZuText("Etwas ganz anderes"), "unklar");
  assert.equal(await detailZu([]), "unklar");
});
