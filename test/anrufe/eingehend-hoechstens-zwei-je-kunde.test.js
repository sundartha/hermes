import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { e164Endung } from "../../src/begriffe/inbound-path-decision.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, mcpPost, postTelnyxIncoming, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const AUFTRAG = "Tisch fuer zwei reservieren (hoechstens zwei eingehend)";
const ABWEISUNG = /<Say [^>]*>This line is currently unavailable\. Please try again later\. Goodbye\.<\/Say>\s*<Hangup\/>\s*<\/Response>\s*$/;
const KUNDEN_ANZAHL = 10;
const OHNE_MINUTEN = "t_zwei_ohne_minuten";
const GENUG_PLAETZE = "80";
const AGENT_ID = "agent_zwei_je_kunde";

const kundeVon = (index) => `t_zwei_${index}`;
const KUNDEN = Array.from({ length: KUNDEN_ANZAHL }, (_, index) => kundeVon(index));
const ALLE_KUNDEN = [...KUNDEN, OHNE_MINUTEN];
const subVon = (kunde) => `sub-${kunde}`;
const nummerVon = (kunde) => `+1202555${String(3000 + ALLE_KUNDEN.indexOf(kunde))}`;

const seed = () =>
  seedState({
    tenants: ALLE_KUNDEN.map((id) => ({
      id,
      status: "active",
      idpSubject: subVon(id),
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...(id === OHNE_MINUTEN ? {} : kontingentSaat()),
    })),
    numbers: ALLE_KUNDEN.map((tenantId) => vorspannSeedNummer({ tenantId, nummer: nummerVon(tenantId) })),
    profiles: Object.fromEntries(ALLE_KUNDEN.map((id) => [id, { maxCallsPerHour: 100 }])),
  });

const umgebung = {};

before(async () => {
  umgebung.idp = await startIdp();
  umgebung.empfaenger = await startEmpfaenger();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannMandantenUmgebung(ALLE_KUNDEN),
      MULTI_TENANT: "true",
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: umgebung.idp.issuer,
      ELEVENLABS_PLAETZE: GENUG_PLAETZE,
      ELEVENLABS_AGENT_ID: AGENT_ID,
      METRIKEN_OTLP_URL: umgebung.empfaenger.url,
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    },
    seed: seed(),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [ALLE_KUNDEN] }],
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.empfaenger?.stop();
  await umgebung.idp?.close();
});

let kundenZaehler = 0;
const neuerKunde = () => {
  assert.ok(kundenZaehler < KUNDEN.length, "Testaufbau: KUNDEN_ANZAHL reicht nicht, jeder Fall braucht eigene Kunden");
  return KUNDEN[kundenZaehler++];
};

let anrufZaehler = 0;
const neueSid = () => `CAzweijekunde${(anrufZaehler += 1)}`;

async function rufeKundenAn(kunde, callSid = neueSid()) {
  const antwort = await postTelnyxIncoming(umgebung.srv, { callSid, from: "+12025557001", to: nummerVon(kunde) });
  assert.equal(antwort.status, HTTP_OK);
  return { callSid, xml: await antwort.text() };
}

async function wirdAngenommen(kunde, warum, callSid) {
  const anruf = await rufeKundenAn(kunde, callSid);
  assert.match(anruf.xml, /<Dial/, `${warum}: erwartet wird die Annahme, bekommen:\n${anruf.xml}`);
  return anruf.callSid;
}

async function wirdAbgewiesen(kunde, warum, callSid) {
  const anruf = await rufeKundenAn(kunde, callSid);
  assert.match(anruf.xml, ABWEISUNG, `${warum}: erwartet werden Ansage und Auflegen, bekommen:\n${anruf.xml}`);
  assert.doesNotMatch(anruf.xml, /<Dial/, warum);
  return anruf.callSid;
}

async function mitZweiLaufenden(kunde) {
  return [await wirdAngenommen(kunde, "Vorbedingung: der erste Anruf wird angenommen"), await wirdAngenommen(kunde, "Vorbedingung: der zweite Anruf wird angenommen")];
}

async function telnyxMeldetEnde(callSid) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/status`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: callSid, CallStatus: "completed" }),
  });
  await antwort.arrayBuffer();
  return antwort.status;
}

const ANRUF_SQL = "SELECT stream_token, elevenlabs_conversation_id FROM call WHERE twilio_sid = $1";

async function elevenLabsVerbindet(kunde, callSid) {
  const anruf = async () => {
    const { rows } = await umgebung.srv.sql(ANRUF_SQL, [callSid]);
    return rows[0];
  };
  const conversationId = `conv_${callSid}`;
  const { stream_token: bindung } = await anruf();
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/webhooks/elevenlabs/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-hermes-init-token": EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({ ...initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId }), called_number: nummerVon(kunde) }),
  });
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: ElevenLabs verbindet das Gespraech: ${await antwort.text()}`);
  assert.equal((await anruf()).elevenlabs_conversation_id, conversationId, "Vorbedingung: der Anruf ist mit dem Gespraech verbunden");
}

const rufeAusgehendAn = async (kunde, to) => {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": subVon(kunde) },
    body: JSON.stringify({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  assert.equal(antwort.status, HTTP_OK, `der ausgehende Anruf wird angenommen: ${await antwort.text()}`);
};

const NUTZUNG_SQL = `SELECT (SELECT calls::int FROM usage WHERE tenant_id = $1) AS anrufe,
  (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event WHERE tenant_id = $1) AS minuten`;

async function nutzungVon(kunde) {
  const { rows } = await umgebung.srv.sql(NUTZUNG_SQL, [kunde]);
  return rows[0];
}

async function sichtDesKunden(t, kunde) {
  await umgebung.srv.warteBis(t, async () => (await nutzungVon(kunde)).anrufe >= ZWEI_ANRUFE.nutzung.anrufe);
  const token = await umgebung.idp.sign({ sub: subVon(kunde) });
  const ergebnis = await readToolResult(await mcpPost(`${umgebung.srv.localUrl}/mcp`, token, toolCall("list_calls", { language: "en" })));
  assert.ok(ergebnis.structuredContent?.calls, `list_calls antwortet: ${JSON.stringify(ergebnis)}`);
  return { anrufliste: ergebnis.structuredContent.calls.length, nutzung: await nutzungVon(kunde) };
}

const ZWEI_ANRUFE = { anrufliste: 2, nutzung: { anrufe: 2, minuten: 0 } };

test("Laufen bei einem Kunden zwei eingehende Anrufe, hoert der dritte Anrufer die Ansage und wird aufgelegt, beim Kunden entsteht nichts", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await mitZweiLaufenden(kunde);
  assert.deepEqual(await sichtDesKunden(t, kunde), ZWEI_ANRUFE, "Vorbedingung: der Kunde sieht zwei Anrufe");
  await wirdAbgewiesen(kunde, "der dritte gleichzeitige Anruf");
  assert.deepEqual(await sichtDesKunden(t, kunde), ZWEI_ANRUFE, "der abgewiesene Anruf steht weder in der Anrufliste noch in der Nutzung");
});

test("Endet einer der zwei Anrufe, wird genau ein weiterer eingehender Anruf angenommen", GRENZE, async () => {
  const kunde = neuerKunde();
  const [erster] = await mitZweiLaufenden(kunde);
  await wirdAbgewiesen(kunde, "solange beide laufen");
  assert.equal(await telnyxMeldetEnde(erster), HTTP_OK);
  await wirdAngenommen(kunde, "nach dem Ende des ersten Anrufs ist ein Platz frei");
  await wirdAbgewiesen(kunde, "danach laufen wieder zwei");
});

test("Legt einer von zwei Anrufern auf, die mit dem ElevenLabs-Agenten sprechen, wird sofort genau ein weiterer Anruf angenommen, auch ohne Ergebnis von ElevenLabs", GRENZE, async () => {
  const kunde = neuerKunde();
  const laufende = await mitZweiLaufenden(kunde);
  for (const callSid of laufende) await elevenLabsVerbindet(kunde, callSid);
  await wirdAbgewiesen(kunde, "solange beide sprechen");
  assert.equal(await telnyxMeldetEnde(laufende[0]), HTTP_OK);
  await wirdAngenommen(kunde, "nach dem Auflegen des ersten Anrufers ist ein Platz frei");
  await wirdAbgewiesen(kunde, "danach laufen wieder zwei");
});

test("Hat ein Kunde zwei eingehende Anrufe, wird der Anruf bei einem anderen Kunden angenommen", GRENZE, async () => {
  const voll = neuerKunde();
  await mitZweiLaufenden(voll);
  await wirdAbgewiesen(voll, "der erste Kunde ist voll");
  await wirdAngenommen(neuerKunde(), "der andere Kunde hat noch keinen Anruf");
});

test("Zwei laufende ausgehende Anrufe zaehlen eingehend nicht mit: zwei eingehende werden angenommen, erst der dritte abgewiesen", GRENZE, async () => {
  const kunde = neuerKunde();
  await rufeAusgehendAn(kunde, "+12025555101");
  await rufeAusgehendAn(kunde, "+12025555102");
  await mitZweiLaufenden(kunde);
  await wirdAbgewiesen(kunde, "der dritte eingehende");
});

test("Zwei laufende eingehende Anrufe verhindern keinen ausgehenden Anruf desselben Kunden", GRENZE, async () => {
  const kunde = neuerKunde();
  await mitZweiLaufenden(kunde);
  await wirdAbgewiesen(kunde, "eingehend ist der Kunde voll");
  await rufeAusgehendAn(kunde, "+12025555201");
});

test("Meldet Telnyx denselben Anruf zweimal, belegt er nur einen Platz und wird auch bei vollem Kunden nicht abgewiesen", GRENZE, async () => {
  const kunde = neuerKunde();
  const doppelt = await wirdAngenommen(kunde, "erste Zustellung");
  await rufeKundenAn(kunde, doppelt);
  await wirdAngenommen(kunde, "ein zweiter Anruf hat noch Platz");
  const wiederholt = await rufeKundenAn(kunde, doppelt);
  assert.doesNotMatch(wiederholt.xml, /<Hangup/, "die erneute Zustellung legt den laufenden Anruf nicht auf");
  await wirdAbgewiesen(kunde, "der dritte Anruf");
});

test("Meldet Telnyx das Ende des abgewiesenen Anrufs, antwortet Hermes 200 und es entsteht kein Anruf", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await mitZweiLaufenden(kunde);
  const abgewiesen = await wirdAbgewiesen(kunde, "der dritte gleichzeitige Anruf");
  assert.equal(await telnyxMeldetEnde(abgewiesen), HTTP_OK);
  assert.deepEqual(await sichtDesKunden(t, kunde), ZWEI_ANRUFE);
  await wirdAbgewiesen(kunde, "das Ende des abgewiesenen Anrufs macht keinen Platz frei");
});

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);

function zaehlerstand(export_, name, merkmal) {
  const metrik = metrikenVon(export_).find((eintrag) => eintrag.name === name);
  const punkte = metrik?.sum.dataPoints ?? [];
  const wertVon = (punkt) => {
    const attribut = punkt.attributes.find((eintrag) => eintrag.key === merkmal);
    return attribut.value.stringValue;
  };
  return Object.fromEntries(punkte.map((punkt) => [wertVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]));
}

const naechsterExport = async (t) => {
  const danachErfasste = exporteAbJetzt(umgebung.empfaenger);
  const export_ = await umgebung.srv.warteBis(t, () => danachErfasste().at(0), [umgebung.empfaenger.ereignisse]);
  return { gestartet: zaehlerstand(export_, "hermes.call.started", "direction").inbound ?? 0, abgelehnt: zaehlerstand(export_, "hermes.call.denied", "grund") };
};

test("Die Abweisung zaehlt als abgelehnt mit dem Grund gleichzeitig_eingehend und nicht als gestartet, aufgebrauchte Minuten zaehlen weiter als minutes", GRENZE, async (t) => {
  const kunde = neuerKunde();
  await mitZweiLaufenden(kunde);
  const vorher = await naechsterExport(t);
  await wirdAbgewiesen(kunde, "der dritte gleichzeitige Anruf");
  await wirdAbgewiesen(OHNE_MINUTEN, "der Kunde ohne Minuten");
  const nachher = await naechsterExport(t);
  const zuwachs = (grund) => (nachher.abgelehnt[grund] ?? 0) - (vorher.abgelehnt[grund] ?? 0);
  assert.equal(zuwachs("gleichzeitig_eingehend"), 1);
  assert.equal(zuwachs("minutes"), 1);
  assert.equal(nachher.gestartet, vorher.gestartet, "kein Anruf wurde gestartet");
  const zeile = `[inbound] gleichzeitig_eingehend to=${e164Endung(nummerVon(kunde))}`;
  await umgebung.srv.warteBis(t, () => umgebung.srv.stdout.includes(zeile));
  assert.ok(!umgebung.srv.stdout.includes(nummerVon(kunde)), "die volle Nummer steht nicht im Log");
});
