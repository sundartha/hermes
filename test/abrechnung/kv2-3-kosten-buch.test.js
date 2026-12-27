import { test } from "node:test";
import assert from "node:assert/strict";
import { REIFE } from "../../src/begriffe/abrechnung.ts";
import * as abrechnungsBegriffe from "../../src/begriffe/abrechnung.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { belegDetailAusRohdaten, costEvidenceSumMicroCents } from "../../src/store/cost-evidence.ts";
import * as kostenbuch from "../../src/store/cost-evidence.ts";
import { CONVERSATION_DONE_MIT_KOSTEN } from "../fixtures/elevenlabs-conversations.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const TENANT_ID = "t_kv23";
const TRAEGER_AI_TOKEN = "ai_token";
const TRAEGER_TELNYX_SIP = "telnyx_sip";
const VORLAEUFIG_BETRAG_MIKRO_CENTS = 5000;
const BELEGT_BETRAG_MIKRO_CENTS = 120;
const ZWEI_ZEILEN = 2;
const SUMME_VORLAEUFIG_PLUS_BELEGT_MIKRO_CENTS = 3_500;

const { store } = await makePgTestStore();
await legeMandantAn(store, TENANT_ID);
await store.ensureTenant(TENANT_ID);

async function seedCall() {
  const call = store.createCall({
    direction: "outbound",
    from: "+49123",
    to: "+49456",
    tenantId: TENANT_ID,
  });
  await store.persistCall(call.id);
  return call.id;
}

const buchen = (eingabe) => store.recordCallCostEvidence(eingabe);
const belege = (callId) => store.callCostEvidence(callId);

test("KV2-3 (a): zweiter Aufruf mit derselben (callId, traeger) legt keine zweite Zeile an", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.VORLAEUFIG,
    betragMikroCents: VORLAEUFIG_BETRAG_MIKRO_CENTS,
    waehrung: "USD",
  });
  const zeilen = await belege(callId);
  assert.equal(zeilen.length, 1, "genau eine Zeile fuer diesen Traeger");
  assert.equal(
    zeilen[0].betragMikroCents,
    VORLAEUFIG_BETRAG_MIKRO_CENTS,
    "der zweite Aufruf hat fortgeschrieben",
  );
});

test("KV2-3 (a): dieselbe callId mit ANDEREM traeger legt eine zweite Zeile an", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  await buchen({ callId, traeger: TRAEGER_TELNYX_SIP, reife: REIFE.ERWARTET });
  assert.equal((await belege(callId)).length, ZWEI_ZEILEN, "zwei Traeger = zwei Zeilen");
});

test("KV2-3 (b): erwartet -> vorlaeufig -> belegt schreibt, jeder Schritt erlaubt", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.VORLAEUFIG,
    betragMikroCents: 100,
    waehrung: "USD",
  });
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.BELEGT,
    betragMikroCents: BELEGT_BETRAG_MIKRO_CENTS,
    waehrung: "USD",
  });
  const [zeile] = await belege(callId);
  assert.equal(zeile.reife, REIFE.BELEGT);
  assert.equal(zeile.betragMikroCents, BELEGT_BETRAG_MIKRO_CENTS);
});

test("KV2-3 (b): ein neuerer vorlaeufiger Beleg ersetzt Betrag, Versuch und Detail des aelteren in derselben Zeile", async () => {
  const callId = await seedCall();
  const vorlaeufig = { callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.VORLAEUFIG, waehrung: "USD" };
  await buchen({ ...vorlaeufig, betragMikroCents: 1, versuche: 1 });
  await buchen({ ...vorlaeufig, betragMikroCents: 2, versuche: 2, detail: { tier: "zweiter-versuch" } });
  assert.deepEqual(
    (await belege(callId)).map(({ reife, betragMikroCents, versuche, detail }) => ({ reife, betragMikroCents, versuche, detail })),
    [{ reife: REIFE.VORLAEUFIG, betragMikroCents: 2, versuche: 2, detail: { tier: "zweiter-versuch" } }],
  );
});

test("KV2-3 (b): erwartet -> belegt (Ueberspringen von vorlaeufig) wirft nicht", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  await assert.doesNotReject(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.BELEGT,
      betragMikroCents: 50,
      waehrung: "USD",
    }),
  );
});

test("KV2-3 (b)(i): erwartet/vorlaeufig/belegt -> beleg_strukturell_unbeschaffbar werfen nicht", async () => {
  for (const vorReife of [REIFE.ERWARTET, REIFE.VORLAEUFIG, REIFE.BELEGT]) {
    const callId = await seedCall();
    await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: vorReife });
    await assert.doesNotReject(
      buchen({
        callId,
        traeger: TRAEGER_AI_TOKEN,
        reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
      }),
      `Vorzustand '${vorReife}' darf nach beleg_strukturell_unbeschaffbar wechseln`,
    );
  }
});

test("KV2-3 (b)(ii): aus beleg_strukturell_unbeschaffbar heraus werfen erwartet/vorlaeufig/belegt", async () => {
  for (const nachReife of [REIFE.ERWARTET, REIFE.VORLAEUFIG, REIFE.BELEGT]) {
    const callId = await seedCall();
    await buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
    });
    await assert.rejects(
      buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: nachReife }),
      /Rueckschritt/,
      `terminal -> '${nachReife}' muss werfen`,
    );
  }
});

test("KV2-3 (b)(iii): terminal -> terminal ist ein No-Op und wirft nicht", async () => {
  const callId = await seedCall();
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
  });
  await assert.doesNotReject(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
      betragMikroCents: 999,
      waehrung: "USD",
    }),
  );
  const [zeile] = await belege(callId);
  assert.equal(zeile.betragMikroCents, null, "der abweichende Betrag wurde NICHT uebernommen");
});

test("KV2-3 (b)(iv): belegt->vorlaeufig, belegt->erwartet, vorlaeufig->erwartet werfen", async () => {
  const faelle = [
    [REIFE.BELEGT, REIFE.VORLAEUFIG],
    [REIFE.BELEGT, REIFE.ERWARTET],
    [REIFE.VORLAEUFIG, REIFE.ERWARTET],
  ];
  for (const [von, nach] of faelle) {
    const callId = await seedCall();
    await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: von });
    await assert.rejects(
      buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: nach }),
      /Rueckschritt/,
      `'${von}' -> '${nach}' muss werfen`,
    );
  }
});

test("KV2-3 (e): die Summe zaehlt nur vorlaeufig und belegt", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: "research_fee", reife: REIFE.ERWARTET });
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.VORLAEUFIG,
    betragMikroCents: 1_000,
    waehrung: "USD",
  });
  await buchen({
    callId,
    traeger: TRAEGER_TELNYX_SIP,
    reife: REIFE.BELEGT,
    betragMikroCents: 2_500,
    waehrung: "USD",
  });
  assert.equal(
    costEvidenceSumMicroCents(await belege(callId)),
    SUMME_VORLAEUFIG_PLUS_BELEGT_MIKRO_CENTS,
  );
});

test("KV2-3 (e): eine erwartet-Zeile traegt NICHTS bei, auch nicht die 0", async () => {
  const callId = await seedCall();
  await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  const zeilen = await belege(callId);
  assert.equal(zeilen[0].betragMikroCents, null, "kein erfundener Betrag");
  assert.equal(costEvidenceSumMicroCents(zeilen), 0);
});

test("KV2-3 (e): eine terminale Zeile mit Betrag traegt nicht bei", async () => {
  const callId = await seedCall();
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.BELEGT,
    betragMikroCents: 777,
    waehrung: "USD",
  });
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
  });
  assert.equal(costEvidenceSumMicroCents(await belege(callId)), 0);
});

test("KV2-3 (f): das VOLLSTAENDIGE EL-Antwortobjekt erzeugt nur Allowlist-Schluessel", () => {
  const detail = belegDetailAusRohdaten(CONVERSATION_DONE_MIT_KOSTEN);
  assert.ok(detail, "die Fixture traegt Allowlist-Treffer");
  const ALLOWLIST_AUSGABE = new Set([
    "llm_price",
    "platform_price",
    "analysis_price",
    "billed_sec",
    "call_duration_secs",
    "rate",
    "tier",
  ]);
  for (const schluessel of Object.keys(detail)) assert.ok(ALLOWLIST_AUSGABE.has(schluessel));
  assert.equal(detail.llm_price, CONVERSATION_DONE_MIT_KOSTEN.metadata.charging.llm_price);
  assert.equal(
    detail.platform_price,
    CONVERSATION_DONE_MIT_KOSTEN.metadata.charging.platform_price,
  );
  assert.equal(detail.analysis_price, 0);
  assert.equal(detail.call_duration_secs, CONVERSATION_DONE_MIT_KOSTEN.metadata.call_duration_secs);
  assert.equal(detail.tier, "starter");
});

test("KV2-3 (f): kein Transkript-, Rufnummern- oder Analysetext-Feld rutscht durch", () => {
  const detail = belegDetailAusRohdaten(CONVERSATION_DONE_MIT_KOSTEN);
  const serialisiert = JSON.stringify(detail);
  assert.ok(!serialisiert.includes("Jonas Beispiel"), "kein Transkript-Wortlaut");
  assert.ok(!serialisiert.includes("***2163"), "keine (auch maskierte) Rufnummer");
  assert.ok(!serialisiert.includes("completed the test call"), "kein Analysetext");
});

test("KV2-3 (f): ein gleichnamiger price-Leaf unter fremdem Elternsegment faellt raus", () => {
  const detail = belegDetailAusRohdaten(CONVERSATION_DONE_MIT_KOSTEN);
  const serialisiert = JSON.stringify(detail);
  assert.equal(detail.input_price, undefined);
  assert.ok(!serialisiert.includes("0.0036"), "der llm_usage-Preis ist nicht durchgerutscht");
});

test("KV2-3 (f): der Schreibweg selbst filtert - ein roher Anbieter-Body als detail landet NICHT ungefiltert in der Zeile", async () => {
  const callId = await seedCall();
  const rohDetail = {
    transcript: "Hallo Herr Mueller, hier ist der KI-Assistent",
    external_number: "+4915799990001",
    secret: "sk-live-abc",
    llm_price: VORLAEUFIG_BETRAG_MIKRO_CENTS,
  };
  const evidence = await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.VORLAEUFIG,
    betragMikroCents: VORLAEUFIG_BETRAG_MIKRO_CENTS,
    waehrung: "USD",
    detail: rohDetail,
  });
  const [gespeichert] = await belege(callId);
  for (const detail of [evidence.detail, gespeichert.detail]) {
    assert.deepEqual(detail, { llm_price: VORLAEUFIG_BETRAG_MIKRO_CENTS }, "nur der Allowlist-Treffer bleibt uebrig");
    const serialisiert = JSON.stringify(detail);
    assert.ok(!serialisiert.includes("Mueller"), "kein Transkript im gespeicherten detail");
    assert.ok(!serialisiert.includes("+4915799990001"), "keine Rufnummer im gespeicherten detail");
    assert.ok(!serialisiert.includes("sk-live-abc"), "kein Secret im gespeicherten detail");
  }
});

test("KV2-3: unbekannter traeger / unbekannte reife werfen", async () => {
  const callId = await seedCall();
  await assert.rejects(
    buchen({ callId, traeger: "kein_solcher_traeger", reife: REIFE.ERWARTET }),
    /Traeger/,
  );
  await assert.rejects(
    buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: "kein_solcher_wert" }),
    /Reife/,
  );
  assert.deepEqual(await belege(callId), [], "eine ungueltige Eingabe hinterlaesst keine Zeile");
});

test("KV2-3: erwartet mit Betrag wirft (nie 0, nie ein Platzhalter)", async () => {
  const callId = await seedCall();
  await assert.rejects(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.ERWARTET,
      betragMikroCents: 0,
    }),
  );
});

test("KV2-3: Betrag ohne Waehrung wirft; Bruchzahl/negativ werfen", async () => {
  const callId = await seedCall();
  await assert.rejects(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.VORLAEUFIG,
      betragMikroCents: 100,
    }),
  );
  await assert.rejects(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.VORLAEUFIG,
      betragMikroCents: 1.5,
      waehrung: "USD",
    }),
  );
  await assert.rejects(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.VORLAEUFIG,
      betragMikroCents: -5,
      waehrung: "USD",
    }),
  );
  assert.deepEqual(await belege(callId), []);
});

test("KV2-3: eine Rufnummer als beleg_ref wirft", async () => {
  const callId = await seedCall();
  await assert.rejects(
    buchen({
      callId,
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.ERWARTET,
      belegRef: "+4915799990001",
    }),
  );
});

test("KV2-3: unbekannte callId wirft (keine verwaiste Zeile)", async () => {
  await assert.rejects(
    buchen({
      callId: "call_nicht_vorhanden",
      traeger: TRAEGER_AI_TOKEN,
      reife: REIFE.ERWARTET,
    }),
    /nicht gefunden/,
  );
  assert.deepEqual(await belege("call_nicht_vorhanden"), []);
});

test("KV2-3: tenantId stammt aus dem Anruf, nicht aus der Eingabe", async () => {
  const callId = await seedCall();
  const evidence = await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.ERWARTET,
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  assert.equal(evidence.tenantId, TENANT_ID, "die Eingabe-tenantId wird ignoriert");
  assert.equal((await belege(callId))[0].tenantId, TENANT_ID);
});

test("KV2-3 (g): erste Zeile bekommt eine cce_-Id und ist die gespeicherte Zeile", async () => {
  const callId = await seedCall();
  const evidence = await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.ERWARTET,
  });
  assert.match(evidence.id, /^cce_/);
  assert.deepEqual(await belege(callId), [evidence]);
});

test("KV2-3 (g): Fortschreibung liefert die gespeicherte Zeile", async () => {
  const callId = await seedCall();
  const erste = await buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET });
  const evidence = await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.BELEGT,
    betragMikroCents: BELEGT_BETRAG_MIKRO_CENTS,
    waehrung: "USD",
  });
  assert.equal(evidence.id, erste.id, "die Fortschreibung behaelt die Kennung der Zeile");
  assert.equal(evidence.reife, REIFE.BELEGT);
  assert.equal(evidence.betragMikroCents, BELEGT_BETRAG_MIKRO_CENTS);
  assert.deepEqual(await belege(callId), [evidence]);
});

test("KV2-3 (g): wiederholter terminaler Stand liefert dieselbe Zeile und legt keine zweite an", async () => {
  const callId = await seedCall();
  const eingabe = {
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.STRUKTURELL_UNBESCHAFFBAR,
  };
  const erste = await buchen(eingabe);
  const zweite = await buchen(eingabe);
  assert.deepEqual(zweite, erste);
  assert.equal((await belege(callId)).length, 1);
});

test("KV2-3 (g): Reife-Rueckschritt nennt Reifen, Anruf und Traeger in der Fehlermeldung", async () => {
  const callId = await seedCall();
  await buchen({
    callId,
    traeger: TRAEGER_AI_TOKEN,
    reife: REIFE.BELEGT,
    betragMikroCents: BELEGT_BETRAG_MIKRO_CENTS,
    waehrung: "USD",
  });
  await assert.rejects(
    buchen({ callId, traeger: TRAEGER_AI_TOKEN, reife: REIFE.ERWARTET }),
    (fehler) => {
      assert.ok(fehler.message.includes(`'${REIFE.BELEGT}' -> '${REIFE.ERWARTET}'`));
      assert.ok(fehler.message.includes(`call=${callId}`));
      assert.ok(fehler.message.includes(`traeger=${TRAEGER_AI_TOKEN}`));
      return true;
    },
  );
});

test("Kostenbuch und Abrechnungsbegriffe liefern dieselben Belegfunktionen", () => {
  for (const name of ["isBelegRef", "summierbareBelegzeilen", "costEvidenceSumMicroCents"]) {
    assert.equal(typeof kostenbuch[name], "function", `das Kostenbuch liefert ${name} weiter`);
    assert.equal(
      abrechnungsBegriffe[name],
      kostenbuch[name],
      `erwartet: ${name} gibt es nur einmal, in den Abrechnungsbegriffen`,
    );
  }
});
