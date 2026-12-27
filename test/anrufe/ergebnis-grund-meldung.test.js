import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ergebnisZustand } from "../../src/anrufe/ergebnis-zustand.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { seedState, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const speicherStand = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) ? stand : null;
  });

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

const SUMME = "Kurz.";
const KOPF = { de: `Anruf bei ${ZIEL}`, fr: `Appel vers ${ZIEL}`, en: `Call to ${ZIEL}` };

const SATZ = {
  de: {
    menue: "Nicht erledigt: Erreicht wurde nur eine Menü-Ansage, keine Person.",
    mailbox: "Nicht erledigt: Erreicht wurde nur eine Mailbox, keine Person.",
    ablehnung: "Nicht erledigt: Die Gegenseite hat abgelehnt.",
  },
  fr: {
    menue: "Non effectué : seul un menu vocal a été atteint, aucune personne.",
    mailbox: "Non effectué : seule une messagerie vocale a été atteinte, aucune personne.",
    ablehnung: "Non effectué : votre interlocuteur a refusé.",
  },
  en: {
    menue: "Not done: only an automated menu was reached, no person.",
    mailbox: "Not done: only a voicemail box was reached, no person.",
    ablehnung: "Not done: the other side declined.",
  },
};

const NUR_MENUE = ["not_done", "menu-only"];
const NUR_MAILBOX = ["not_done", "mailbox"];
const ABGELEHNT = ["not_done", "declined"];

const jeSprache = (sprache) => ({
  [`menue_${sprache}`]: { sprache, transcript: NUR_AGENT, satz: SATZ[sprache].menue, zustand: NUR_MENUE },
  [`mailbox_${sprache}`]: {
    sprache,
    transcript: AUF_BAND,
    modell: MAILBOX_MODELL,
    satz: SATZ[sprache].mailbox,
    zustand: NUR_MAILBOX,
  },
  [`ablehnung_${sprache}`]: {
    sprache,
    transcript: ABSAGE,
    modell: ABLEHNUNG_MODELL,
    satz: SATZ[sprache].ablehnung,
    zustand: ABGELEHNT,
  },
});

const FAELLE = {
  ...jeSprache("de"),
  ...jeSprache("fr"),
  ...jeSprache("en"),
  fremdsprache: { sprache: "es", kopf: KOPF.en, transcript: NUR_AGENT, satz: null, zustand: NUR_MENUE },
  mailboxTrotzZusage: {
    transcript: ZUSAGE,
    modell: { ...ZUSAGE_MODELL, ...MAILBOX_MODELL },
    satz: SATZ.de.mailbox,
    zustand: NUR_MAILBOX,
  },
  mailboxOhneAnsage: { transcript: NUR_AGENT, modell: MAILBOX_MODELL, satz: SATZ.de.mailbox, zustand: NUR_MAILBOX },
  bestaetigt: {
    transcript: ZUSAGE,
    modell: ZUSAGE_MODELL,
    summary: "Termin [Dienstag] steht.",
    satz: null,
    zustand: ["done_confirmed", null],
  },
  mailboxUnbekannt: { transcript: AUF_BAND, modell: { reached: "voicemail" }, satz: null, zustand: ["unconfirmed", null] },
  eingehend: { direction: "inbound", transcript: NUR_AGENT, kopf: `Anruf von ${ANRUFER}`, satz: null, zustand: NUR_MENUE },
};

const ABBRUCH = "abbruchImMenue";
const OHNE_MODELL_TEXT = "ohneModellText";
const OHNE_TEXT_FALL = { transcript: NUR_AGENT, summary: null };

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
    const anfrage = JSON.parse(body);
    if (!anfrage.tools) vermerke(String(anfrage.system));
    const name = [...Object.keys(FAELLE), OHNE_MODELL_TEXT].find((key) => body.includes(marke(key)));
    const fall = name === OHNE_MODELL_TEXT ? OHNE_TEXT_FALL : (FAELLE[name] ?? {});
    const summary = fall.summary === null ? {} : { summary: fall.summary ?? SUMME };
    const antwort = JSON.stringify({ ...summary, actionItems: [], ...fall.modell });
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
  const ohneText = anrufZu(OHNE_MODELL_TEXT, OHNE_TEXT_FALL);
  const calls = [...Object.entries(FAELLE).map(([name, fall]) => anrufZu(name, fall)), abbruch, ohneText];
  gespraeche = await starteFertigeGespraeche(calls);
  srv = await starteHermesAufPglite({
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
  stand = await speicherStand(
    t,
    srv,
    (s) => gemeldet.every((c) => s.notifications.some((m) => m.callId === c.id)) && srv.stdout.includes("[summary]"),
  );
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const anrufVon = (name) => stand.calls.find((c) => c.id === `call_${name}`);
const hinweisVon = (name) => stand.notifications.find((n) => n.callId === `call_${name}`);

const gespeicherteZusammenfassung = (fall) => (fall.summary === null ? null : (fall.summary ?? SUMME));

for (const [name, fall] of Object.entries(FAELLE)) {
  test(`Anrufmeldung 4059: ${name}`, () => {
    const kopf = fall.kopf ?? KOPF[fall.sprache ?? "de"];
    const zusammenfassung = gespeicherteZusammenfassung(fall);
    assert.equal(anrufVon(name).summary ?? null, zusammenfassung, `die gespeicherte Zusammenfassung traegt keinen angehaengten Satz: ${anrufVon(name).summary}`);
    const ergebnis = ergebnisZustand({ ...anrufVon(name), transcript: fall.transcript });
    assert.deepEqual([ergebnis.result_state, ergebnis.result_reason], fall.zustand);
    const { title: titel, body: meldung } = hinweisVon(name);
    const texte = LOCALES[fall.sprache ?? "de"] ?? LOCALES.en;
    assert.equal(titel, texte.postCall.summaryTitle, "der Titel steht in der Sprache des Anrufs");
    if (zusammenfassung !== null) assert.equal(meldung, `${kopf}: ${zusammenfassung}`, `die Benachrichtigung traegt keinen angehaengten Satz: ${meldung}`);
    assert.ok(meldung.startsWith(kopf), meldung);
    if (fall.satz) assert.ok(!meldung.includes(fall.satz), `die Benachrichtigung traegt keinen angehaengten Grundsatz: ${meldung}`);
    assert.ok(!meldung.includes("undefined"), `kein undefined in der Benachrichtigung: ${meldung}`);
  });
}

test("Anrufmeldung 4059: liefert das Modell keinen Zusammenfassungstext, gilt die Zusammenfassung als gescheitert: keine Zusammenfassung, keine Meldung, das Transkript bleibt", () => {
  assert.equal(anrufVon(OHNE_MODELL_TEXT).summary ?? null, null);
  assert.equal(hinweisVon(OHNE_MODELL_TEXT), undefined, "ohne Zusammenfassung gibt es keine Meldung, auch keine mit undefined oder leerem Text");
  assert.ok(anrufVon(OHNE_MODELL_TEXT).transcript.length > 0, "das Transkript bleibt fuer den naechsten Versuch");
});

test("Anrufmeldung 4059: nicht zustande gekommener Anruf im Menue nennt in der Benachrichtigung nur den Statustext", () => {
  assert.equal(hinweisVon(ABBRUCH).body, `${ZIEL} (Status: failed, Grund: die Verbindung kam nicht zustande)`);
});

test("Anrufmeldung 4059: der Auswertungsauftrag fragt, wer erreicht wurde, auch nach einer Mailbox", () => {
  assert.ok(modell.anfragen.length > 0);
  for (const auftrag of modell.anfragen) assert.ok(auftrag.includes('"reached"') && auftrag.includes('"mailbox"'), auftrag);
});
