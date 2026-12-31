import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import {
  ANBIETER_WIRD_GEWAEHLT,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  aufbau,
  mitServer,
  neueAnrufe,
  rufe,
  wahlenBeimAnbieter,
} from "../helpers/ausgehende-sperren.js";

const ZEITGRENZE = { timeout: 120_000 };
const GESPERRTE_SONDERNUMMER = "+4918012345678";
const UNGUELTIGE_NUMMERN = ["+4901737123456", "+431234", "+49.30.123456"];

const stand = {};

before(async () => {
  const empfaenger = await startEmpfaenger();
  const env = {
    ...ANBIETER_WIRD_GEWAEHLT,
    METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
    METRIKEN_INTERVALL_MS: "50",
    METRIKEN_OTLP_URL: empfaenger.url,
  };
  const bereit = Promise.withResolvers();
  const ende = Promise.withResolvers();
  const lauf = mitServer({ seed: aufbau([{ name: "kunde" }]), env }, async (srv) => {
    const antworten = [];
    for (const to of UNGUELTIGE_NUMMERN) antworten.push(await rufe(srv, "kunde", { to }));
    const danach = await rufe(srv, "kunde", { to: GESPERRTE_SONDERNUMMER });
    assert.equal(danach.status, HTTP_FORBIDDEN, "Vorbedingung: der letzte Anruf wird als Sondernummer abgelehnt und steht damit sicher im Protokoll");
    bereit.resolve({ srv, empfaenger, antworten });
    await ende.promise;
  });
  lauf.catch(bereit.reject);
  Object.assign(stand, await bereit.promise, {
    stop: async () => {
      ende.resolve();
      await lauf;
      await empfaenger.stop();
    },
  });
}, ZEITGRENZE);

after(() => stand.stop?.(), ZEITGRENZE);

function sondernummerProtokolliert() {
  const zeilen = stand.srv.stdout.split("\n");
  return zeilen.some((zeile) => zeile.includes("[audit] place_call_denied ") && zeile.includes("grund=denylist"));
}

function grundUndAnzahl({ attributes, asInt, asDouble }) {
  const grund = attributes.find(({ key }) => key === "grund");
  return [grund.value.stringValue, Number(asInt ?? asDouble)];
}

function abgelehnteJeGrund(export_) {
  const zaehler = metrikenVon(export_).find(({ name }) => name === "hermes.call.denied");
  return Object.fromEntries((zaehler?.sum.dataPoints ?? []).map(grundUndAnzahl));
}

function exportMitSondernummer() {
  const exporte = stand.empfaenger.exporte.map(abgelehnteJeGrund);
  return exporte.findLast(({ denylist }) => denylist === 1);
}

test("Eine ungültige Nummer wird mit 400 und dem Grund format abgelehnt, und es wird nicht gewählt", ZEITGRENZE, async () => {
  const abgelehnt = { status: HTTP_BAD_REQUEST, body: { error: "invalid_e164", reason: "format" } };
  assert.deepEqual(stand.antworten, [abgelehnt, abgelehnt, abgelehnt]);
  assert.deepEqual(await neueAnrufe(stand.srv), [], "kein Anruf entsteht");
  assert.equal(wahlenBeimAnbieter(stand.srv), 0, "beim Anbieter wird nicht gewählt");
});

test("Eine ungültige Nummer steht nie im Klartext im Protokoll", ZEITGRENZE, async (t) => {
  await stand.srv.warteBis(t, sondernummerProtokolliert);
  assert.deepEqual(UNGUELTIGE_NUMMERN.filter((nummer) => stand.srv.stdout.includes(nummer)), [], "Nummern, die im Klartext im Protokoll stehen");
});

test("Der Betreiber sieht ungültige Nummern im Zähler der abgelehnten Anrufe unter dem Grund format", ZEITGRENZE, async (t) => {
  const gezaehlt = await stand.srv.warteBis(
    t,
    exportMitSondernummer,
    [stand.empfaenger.ereignisse],
  );
  assert.deepEqual(gezaehlt, { format: 3, denylist: 1 });
});
