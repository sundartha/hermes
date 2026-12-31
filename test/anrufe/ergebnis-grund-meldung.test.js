import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { seedState, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const ZEITGRENZE_MS = 120_000;
const ANRUF_VOR_S = 5;
const HTTP_OK = 200;
const TENANT = "t_4059_meldung";
const ZIEL = "+4915112345678";
const ANRUFER = "+4915187654321";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";

const AGENT = { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an." };
const ansage = (text) => ({ role: "caller", text });
const NUR_AGENT = [AGENT];
const AUF_BAND = [AGENT, ansage("Sie sind mit der Mailbox verbunden.")];
const ABSAGE = [AGENT, ansage("Nein, das vergeben wir nicht.")];
const ZUSAGE = [AGENT, ansage("Ja, Dienstag passt.")];

const MAILBOX_MODELL = { reached: "mailbox" };
const ABLEHNUNG_MODELL = { counterparty_answer: { kind: "declined", text: "Es gibt keinen Termin.", quote: "das vergeben wir nicht" } };
const ZUSAGE_MODELL = { objective_achieved: true, counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Dienstag passt" } };

const FAELLE = {
  ablehnung_de: {
    lage: "Lehnt die Gegenseite ab",
    transcript: ABSAGE,
    modell: ABLEHNUNG_MODELL,
    summary: "Es gibt keinen Termin.",
    meldung: { title: LOCALES.de.postCall.summaryTitle, body: `Anruf bei ${ZIEL}: Es gibt keinen Termin.`, reason: null },
  },
  mailbox_fr: {
    lage: "Erreicht ein französischer Anruf nur die Mailbox",
    sprache: "fr",
    transcript: AUF_BAND,
    modell: MAILBOX_MODELL,
    summary: "Messagerie.",
    meldung: { title: LOCALES.fr.postCall.summaryTitle, body: `Appel vers ${ZIEL}: Messagerie.`, reason: null },
  },
  menue_en: {
    lage: "Meldet sich bei einem englischen Anruf niemand",
    sprache: "en",
    transcript: NUR_AGENT,
    summary: "Nobody spoke.",
    meldung: { title: LOCALES.en.postCall.summaryTitle, body: `Call to ${ZIEL}: Nobody spoke.`, reason: null },
  },
  fremdsprache: {
    lage: "Spricht der Anruf eine Sprache ohne eigene Texte",
    sprache: "es",
    transcript: NUR_AGENT,
    summary: "Nadie contesta.",
    meldung: { title: LOCALES.en.postCall.summaryTitle, body: `Call to ${ZIEL}: Nadie contesta.`, reason: null },
  },
  bestaetigt: {
    lage: "Sagt die Gegenseite zu und steht der Tag in Klammern",
    transcript: ZUSAGE,
    modell: ZUSAGE_MODELL,
    summary: "Termin [Dienstag] steht.",
    meldung: { title: LOCALES.de.postCall.summaryTitle, body: `Anruf bei ${ZIEL}: Termin [Dienstag] steht.`, reason: null },
  },
  eingehend: {
    lage: "Ruft jemand den Kunden an",
    direction: "inbound",
    transcript: NUR_AGENT,
    summary: "Kurz.",
    meldung: { title: LOCALES.de.postCall.summaryTitle, body: `Anruf von ${ANRUFER}: Kurz.`, reason: null },
  },
};

const ABBRUCH = "abbruchImMenue";
const OHNE_MODELL_TEXT = "ohneModellText";

const modellAntwort = makeJsonMessage("msg_4059");

const marke = (name) => `Auftrag ${name}.`;

function anrufZu(name, fall) {
  return mitGespraech(seedLaufenderAnruf({
    id: `call_${name}`,
    tenantId: TENANT,
    goal: marke(name),
    direction: fall.direction ?? "outbound",
    language: fall.sprache ?? "de",
    from: ANRUFER,
    to: ZIEL,
    transcript: fall.transcript.map((zeile) => ({ ...zeile, at: ANGENOMMEN_UM })),
  }));
}

let modell;
let gespraeche;
let srv;
let stand;

before(async (t) => {
  modell = await starteAnbieterServer(({ body, res, vermerke }) => {
    vermerke(body);
    const name = Object.keys(FAELLE).find((key) => body.includes(marke(key)));
    const { summary, modell: urteil } = FAELLE[name] ?? {};
    const antwort = JSON.stringify({ summary, actionItems: [], ...urteil });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(modellAntwort([text(antwort)])));
  });
  const abbruch = {
    ...anrufZu(ABBRUCH, { transcript: NUR_AGENT }),
    elevenlabsConversationId: null,
    status: "active",
    answeredAt: isoVor(ANRUF_VOR_S),
    endedAt: null,
  };
  const ohneText = anrufZu(OHNE_MODELL_TEXT, { transcript: NUR_AGENT });
  const calls = [...Object.entries(FAELLE).map(([name, fall]) => anrufZu(name, fall)), abbruch, ohneText];
  gespraeche = await starteFertigeGespraeche(calls);
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...gespraeche.env,
      ANTHROPIC_BASE_URL: modell.url,
      ANTHROPIC_API_KEY: "test-4059-key",
    },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel", ...kontingentSaat() }],
      settings: { allowSummaries: true },
      calls,
    }),
  });
  for (const call of calls) {
    const status = call.id === abbruch.id ? "failed" : "completed";
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${call.id}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: status }),
    });
    assert.equal(antwort.status, HTTP_OK);
  }
  const gemeldet = calls.filter((c) => c.id !== ohneText.id);
  await srv.warteBis(t, async () => {
    const { notifications } = await srv.leseSpeicher();
    return gemeldet.every((c) => notifications.some((m) => m.callId === c.id));
  });
  await srv.warteBis(t, () => modell.anfragen.some((anfrage) => anfrage.includes(marke(OHNE_MODELL_TEXT))), [modell.ereignisse]);
  await srv.hintergrund.abwarten();
  stand = await srv.leseSpeicher();
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const anrufVon = (name) => stand.calls.find((c) => c.id === `call_${name}`);
const hinweisVon = (name) => stand.notifications.find((n) => n.callId === `call_${name}`);

for (const [name, { lage, summary, meldung }] of Object.entries(FAELLE))
  test(`${lage}, bekommt der Kunde die Zusammenfassung ohne angehängten Satz und ohne Fehlergrund`, () => {
    const { title, body, reason } = hinweisVon(name);
    assert.deepEqual({ summary: anrufVon(name).summary, meldung: { title, body, reason } }, { summary, meldung });
  });

test("Anrufmeldung 4059: liefert das Modell keinen Zusammenfassungstext, gilt die Zusammenfassung als gescheitert: keine Zusammenfassung, keine Meldung, das Transkript bleibt", () => {
  assert.equal(anrufVon(OHNE_MODELL_TEXT).summary ?? null, null);
  assert.equal(hinweisVon(OHNE_MODELL_TEXT), undefined, "ohne Zusammenfassung gibt es keine Meldung, auch keine mit undefined oder leerem Text");
  assert.ok(anrufVon(OHNE_MODELL_TEXT).transcript.length > 0, "das Transkript bleibt fuer den naechsten Versuch");
});

test("Anrufmeldung 4059: nicht zustande gekommener Anruf im Menue nennt in der Benachrichtigung nur den Statustext und als Grund den Fehlergrund des Anrufs", () => {
  assert.equal(hinweisVon(ABBRUCH).body, `${ZIEL} (Status: failed, Grund: die Verbindung kam nicht zustande)`);
  assert.equal(hinweisVon(ABBRUCH).reason, "failed");
});
