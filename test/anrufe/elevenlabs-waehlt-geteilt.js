import assert from "node:assert/strict";

import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrStellen } from "../helpers/test-uhr.js";
import { readToolResult, toolCall } from "../helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";

const HTTP_OK = 200;
const RESTE_DES_LETZTEN_FALLS_SQL = ["DELETE FROM leitung_auflegen", "DELETE FROM anruf_frist"];
const ERSTES_ZIEL = 4_915_112_980_000;

export const angenommen = (gespraech) => ({
  status: HTTP_OK,
  koerper: { success: true, message: "Success", conversation_id: gespraech, sip_call_id: `sip_${gespraech}` },
});

function fallBauen(geteilt, nr) {
  const { srv, anbieter, signer, kunde } = geteilt;
  const ziel = `+${ERSTES_ZIEL + nr}`;
  const leitung = `leitung_${nr}`;
  const meldungZu = (angaben) => leitungsmeldung(signer, { leitung, von: kunde.e164, an: ziel, ...angaben });
  const starte = (an = ziel, angaben = {}) => starteAnruf(srv, an, { kopf: kunde.kopf, ...angaben });
  return {
    srv,
    anbieter,
    signer,
    kunde,
    ziel,
    leitung,
    gespraech: `conv_${nr}`,
    meldungZu,
    melde: (angaben) => stelleMeldungZu(srv, meldungZu(angaben)),
    starte,
    async starteAngenommen(an, angaben) {
      const { status, koerper } = await starte(an, angaben);
      assert.equal(status, HTTP_OK, JSON.stringify(koerper));
      return koerper.callId;
    },
    async anrufe() {
      const { calls } = await srv.leseSpeicher();
      const eigene = calls.filter(({ tenantId }) => tenantId === kunde.id);
      return eigene.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
    },
    auftraege: () => anbieter.elevenLabsAuftraege().filter(({ agent_phone_number_id: nummer }) => nummer === `phnum_${kunde.id}`),
    wahlen: () => anbieter.telnyxWahlen().filter(({ from }) => from === kunde.e164),
    aufgelegt: (gesucht = leitung) => anbieter.aufgelegteLeitungen().filter((aufgelegt) => aufgelegt === gesucht),
    async brichAb(callId) {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: kunde.kopf });
      await srv.hintergrund.abwarten();
      return antwort.json();
    },
    async werkzeug(name, argumente) {
      const antwort = await abrufMitFrist(`${srv.localUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...kunde.kopf },
        body: JSON.stringify(toolCall(name, { language: "de", ...argumente })),
      });
      const ergebnis = await readToolResult(antwort);
      assert.ok(!ergebnis.isError, `${name}: ${JSON.stringify(ergebnis)}`);
      return ergebnis.structuredContent;
    },
  };
}

export async function starteGeteiltesHermes(t, { kennung, faelle, angaben = {}, env = {} }) {
  const kunden = vorspannMandanten({ kennung, anzahl: faelle, angaben: { ownerName: "Jonas Beispiel", firstName: "Jonas", ...angaben } });
  const fertigeGespraeche = {};
  const auflegeantworten = [];
  let nr = 0;
  let aktuell = {};
  const hermes = await starteHermes(t, {
    env: { ...NEUER_WEG, MULTI_TENANT: "true", ...env },
    kunden,
    fertigeGespraeche,
    auflegeantworten,
    async startantwort() {
      const gespraech = `conv_${nr}`;
      return (await aktuell.startantwort?.()) ?? angenommen(gespraech);
    },
    gespraechsantwort: () => aktuell.gespraechsantwort?.(),
  });
  await hermes.srv.hintergrund.anhalten();

  return {
    ...hermes,
    async naechsterFall({ startantwort, gespraechsantwort, fertig, beimAuflegen = [] } = {}) {
      nr += 1;
      const fall = fallBauen({ ...hermes, kunde: kunden.naechster() }, nr);
      aktuell = { startantwort, gespraechsantwort };
      if (fertig) fertigeGespraeche[fall.gespraech] = fertig;
      auflegeantworten.splice(0, Infinity, ...beimAuflegen);
      for (const anweisung of RESTE_DES_LETZTEN_FALLS_SQL) await hermes.srv.sql(anweisung);
      await uhrStellen(hermes.srv, new Date(jetztMs()).toISOString());
      return { ...fall, gespraechIstFertig: (stand) => (fertigeGespraeche[fall.gespraech] = stand) };
    },
  };
}
