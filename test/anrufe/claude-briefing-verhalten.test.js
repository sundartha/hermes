import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EL_OUTBOUND_BOOT_ENV, seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./attrappen-server.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const ZIEL = "+4915112345678";

let skript = [];
let anfragen = [];

const nachricht = (content, stop = "end_turn") => ({
  id: "msg_7b",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content,
  stop_reason: stop,
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
});
const text = (t) => ({ status: HTTP_OK, body: nachricht([{ type: "text", text: t }]) });
const hintergrund = (input) => ({
  status: HTTP_OK,
  body: nachricht([{ type: "tool_use", id: "tu_h", name: "hintergrund", input }], "tool_use"),
});
const ausfall = () => ({
  status: HTTP_UNAVAILABLE,
  body: { type: "error", error: { type: "api_error", message: "voruebergehend" } },
});

const attrappe = await starteAttrappe((req, res) => {
  let raw = "";
  req.on("data", (teil) => (raw += teil));
  req.on("end", () => {
    anfragen.push(JSON.parse(raw));
    const antwort = skript.shift() ?? ausfall();
    res.writeHead(antwort.status, { "content-type": "application/json" });
    res.end(JSON.stringify(antwort.body));
  });
});
after(() => attrappe.close());

function neuerLauf(antworten) {
  skript = [...antworten];
  anfragen = [];
}

const BRIEFING_ENV = {
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  LLM_MAX_RETRIES: "2",
  LLM_BACKOFF_MS: "1",
};

async function mitServer({ env = {}, settings = {}, calls = [] }, ablauf) {
  const srv = await starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: attrappe.url, ...env },
    seed: seedState({
      settings,
      calls,
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }],
    }),
  });
  try {
    await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

const anruf = (srv, koerper) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Tisch reservieren", opening_sentence: "Es geht um Folgendes: Tisch reservieren.", ...koerper }),
  });

const gespeicherterAnruf = async (srv) => (await srv.leseSpeicher()).calls.at(-1);

test("R7b-1: Anruf-Vorspann - eine Anfrage mit Deckel, erzwungenem Werkzeug und Auftrag; Hintergrund landet am Anruf", async () => {
  neuerLauf([
    hintergrund({
      summary: "Tischreservierung.",
      recipient_relationship: "Stammlokal",
      key_facts: ["Name Mueller"],
      mandate: { decide_freely: "Uhrzeit ab 19 Uhr", fallback_order: "erst 19, dann 20 Uhr" },
    }),
  ]);
  await mitServer({ env: BRIEFING_ENV }, async (srv) => {
    const res = await anruf(srv, { briefing: "zu zweit", constraints: "nicht rauchen" });
    assert.equal(res.status, HTTP_OK);
    assert.equal(anfragen.length, 1);
    const [a] = anfragen;
    assert.equal(a.model, "claude-sonnet-5");
    assert.equal(a.max_tokens, 700);
    assert.deepEqual(a.tool_choice, { type: "tool", name: "hintergrund" });
    assert.equal(a.tools.length, 1);
    const schema = a.tools[0].input_schema;
    assert.deepEqual(schema.required, ["summary"]);
    assert.deepEqual(
      Object.keys(schema.properties.mandate.properties),
      ["decide_freely", "fallback_order"],
      "das Briefing-Modell bekommt nur Mandatsfelder angeboten, die am Telefon wirken",
    );
    assert.equal(
      a.messages[0].content,
      `AUFTRAG DES NUTZERS: Tisch reservieren\nZUSATZANGABEN DES NUTZERS: zu zweit\nANGERUFENER: ${ZIEL}\nHARTE GRENZEN DES NUTZERS: nicht rauchen`,
    );
    assert.match(a.system, /Der Assistent hat NUR diese Werkzeuge: end_call, take_message\./);
    assert.doesNotMatch(a.system, /im Internet suchen/);
    const gespeichert = await gespeicherterAnruf(srv);
    assert.equal(gespeichert.context.summary, "Tischreservierung.");
    assert.equal(gespeichert.context.recipient_relationship, "Stammlokal");
    assert.deepEqual(gespeichert.context.key_facts, ["Name Mueller"]);
    assert.equal(gespeichert.mandate.decide_freely, "Uhrzeit ab 19 Uhr");
    assert.equal(gespeichert.mandate.fallback_order, "erst 19, dann 20 Uhr");
  });
});

test("R7b-2: ohne Zusatzangaben und Grenzen fehlen die Zeilen; ohne Angabe steht die Zusatzzeile leer", async () => {
  neuerLauf([hintergrund({ summary: "Kurz." })]);
  await mitServer({ env: BRIEFING_ENV }, async (srv) => {
    await anruf(srv, {});
    const [{ content }] = anfragen[0].messages;
    assert.equal(
      content,
      `AUFTRAG DES NUTZERS: Tisch reservieren\nZUSATZANGABEN DES NUTZERS: \nANGERUFENER: ${ZIEL}`,
    );
  });
});

test("R7b-3: schickt das Briefing-Modell das entfallene Feld on_out_of_scope trotzdem, bleibt der übrige Hintergrund erhalten", async () => {
  for (const wert of ["accept_best", "decline", "unbekannt"]) {
    neuerLauf([
      hintergrund({ summary: "A.", mandate: { decide_freely: "bis 50 Euro", on_out_of_scope: wert } }),
      hintergrund({ summary: "B.", mandate: { on_out_of_scope: wert } }),
    ]);
    await mitServer({ env: BRIEFING_ENV }, async (srv) => {
      await anruf(srv, {});
      const mitSpielraum = await gespeicherterAnruf(srv);
      assert.equal(mitSpielraum.context?.summary, "A.", `${wert}: der Hintergrund bleibt erhalten`);
      assert.deepEqual(mitSpielraum.mandate, { decide_freely: "bis 50 Euro" }, `${wert}: nur der Spielraum bleibt`);
    });
    await mitServer({ env: BRIEFING_ENV }, async (srv) => {
      await anruf(srv, {});
      const ohneSpielraum = await gespeicherterAnruf(srv);
      assert.equal(ohneSpielraum.context?.summary, "B.", `${wert}: der Hintergrund bleibt erhalten`);
      assert.equal(ohneSpielraum.mandate, null, `${wert}: ohne weiteres Mandatsfeld gibt es kein Mandat`);
    });
  }
});

test("R7b-4: ungueltige oder fehlende Hintergrund-Antwort - der Anruf geht ohne Hintergrund raus", async () => {
  const faelle = [
    text("nur Text"),
    hintergrund({}),
    hintergrund([1, 2]),
  ];
  for (const antwort of faelle) {
    neuerLauf([antwort]);
    await mitServer({ env: BRIEFING_ENV }, async (srv) => {
      const res = await anruf(srv, {});
      assert.equal(res.status, HTTP_OK);
      assert.equal(anfragen.length, 1);
      assert.equal((await gespeicherterAnruf(srv)).context ?? null, null, JSON.stringify(antwort.body));
    });
  }
});

test("R7b-5: Anbieterausfall - genau ein Versuch, der Anruf geht raus, die Ueberspringen-Meldung nennt den Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  neuerLauf([]);
  await mitServer({ env: BRIEFING_ENV }, async (srv) => {
    const res = await anruf(srv, {});
    assert.equal(res.status, HTTP_OK);
    assert.equal(anfragen.length, 1);
    await srv.warteBis(t, () => /\[precall-briefing\] uebersprungen: \S/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /\[precall-briefing\] uebersprungen: (undefined|Error)/);
    assert.equal((await gespeicherterAnruf(srv)).context ?? null, null);
  });
});

test("R7b-6: Vorspann nur bei beiden Schaltern - sonst keine Anfrage", async () => {
  for (const env of [
    { PRECALL_BRIEFING_ENABLED: "false" },
    { ASSISTANT_CONTEXT_ENABLED: "false" },
  ]) {
    neuerLauf([hintergrund({ summary: "X." })]);
    await mitServer({ env: { ...BRIEFING_ENV, ...env } }, async (srv) => {
      const res = await anruf(srv, {});
      assert.equal(res.status, HTTP_OK);
      assert.equal(anfragen.length, 0, JSON.stringify(env));
    });
  }
});

const ENDE_ZUSTAND = (zusatz = {}) =>
  seedCall({
    id: "ende_7b",
    status: "completed",
    startedAt: "2026-01-01T00:00:00.000Z",
    answeredAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:05:00.000Z",
    goal: "Tisch reservieren",
    transcript: [
      { role: "agent", text: "Guten Tag", at: "2026-01-01T00:00:01.000Z" },
      { role: "caller", text: "Ja bitte", at: "2026-01-01T00:00:02.000Z" },
    ],
    ...zusatz,
  });

const meldeEnde = (srv) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=ende_7b`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
const anrufIn = (stand) => stand.calls.find((c) => c.id === "ende_7b");
const hinweiseIn = (stand) => stand.notifications.filter((n) => n.title === "Neue Call Summary");
const anrufVon = async (srv) => anrufIn(await srv.leseSpeicher());
const hinweise = async (srv) => hinweiseIn(await srv.leseSpeicher());
const speicherBis = (t, srv, bedingung) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return bedingung(stand) && stand;
  });

async function beendeUndWarte(t, srv) {
  await meldeEnde(srv);
  await speicherBis(t, srv, (stand) => anrufIn(stand).billedAt);
}

test("R7b-7: Anrufende - Zusammenfassung wird mit Auftrag und Transkript angefragt und samt Aktionspunkten gespeichert", { timeout: ZEITGRENZE_MS }, async (t) => {
  neuerLauf([
    text(
      JSON.stringify({
        summary: "Tisch ist reserviert.",
        actionItems: ["Bestaetigung abwarten"],
        objective_achieved: "yes",
      }),
    ),
  ]);
  await mitServer({ env: { ANTHROPIC_BASE_URL: attrappe.url }, calls: [ENDE_ZUSTAND()] }, async (srv) => {
    await meldeEnde(srv);
    await speicherBis(t, srv, (stand) => hinweiseIn(stand).length === 1);
    assert.equal(anfragen.length, 1);
    const [a] = anfragen;
    assert.ok(
      a.max_tokens >= 1500,
      `die Antwort mit allen Feldern der Zusammenfassung braucht Platz; abgeschnittenes JSON gilt als gescheitert (#8555): max_tokens ${a.max_tokens}`,
    );
    assert.equal(a.model, "claude-haiku-4-5");
    assert.equal(
      a.messages[0].content,
      "Richtung: outbound\nAuftrag: Tisch reservieren\nAnrufdatum: 2026-01-01 (Europe/Berlin)\n\nTRANSKRIPT:\nAGENT: Guten Tag\nANRUFER: Ja bitte",
    );
    const call = await anrufVon(srv);
    assert.equal(call.summary, "Tisch ist reserviert.");
    assert.equal(call.objectiveAchieved, "yes");
    assert.equal((await hinweise(srv))[0].body, `Anruf bei +4915112345678: Tisch ist reserviert.`);
    const punkte = (await srv.leseSpeicher()).actionItems.filter((i) => i.callId === "ende_7b");
    assert.deepEqual(punkte.map((i) => i.text), ["Bestaetigung abwarten"]);
  });
});

test("R7b-8: ohne Auftrag fehlt die Auftragszeile; ohne Angabe der Modellantwort gilt 'unclear' und es gibt keine Aktionspunkte", { timeout: ZEITGRENZE_MS }, async (t) => {
  neuerLauf([text(JSON.stringify({ summary: "Gespraech gefuehrt." }))]);
  await mitServer({ env: { ANTHROPIC_BASE_URL: attrappe.url }, calls: [ENDE_ZUSTAND({ goal: "" })] }, async (srv) => {
    await meldeEnde(srv);
    await speicherBis(t, srv, (stand) => hinweiseIn(stand).length === 1);
    const [{ content }] = anfragen[0].messages;
    assert.ok(content.startsWith("Richtung: outbound\nAnrufdatum: 2026-01-01 (Europe/Berlin)\n\nTRANSKRIPT:\n"));
    assert.equal((await anrufVon(srv)).objectiveAchieved, "unclear");
    assert.equal((await srv.leseSpeicher()).actionItems.length, 0);
  });
});

test("R7b-9: keine JSON-Antwort - die Zusammenfassung gilt als gescheitert: der Text des Modells wird nicht zur Zusammenfassung, kein Hinweis, das Transkript bleibt fuer den Minutenlauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  neuerLauf([text("Der Tisch ist reserviert.")]);
  await mitServer({ env: { ANTHROPIC_BASE_URL: attrappe.url }, calls: [ENDE_ZUSTAND()] }, async (srv) => {
    await meldeEnde(srv);
    await srv.warteBis(t, () => anfragen.length >= 1 && srv.stdout.includes("[summary]"));
    const call = await anrufVon(srv);
    assert.ok(!String(call.summary ?? "").includes("Der Tisch ist reserviert."), "der Modelltext wird nicht zur Zusammenfassung");
    for (const h of (await srv.leseSpeicher()).notifications) assert.ok(!String(h.body).includes("Der Tisch ist reserviert."), "der Modelltext steht in keinem Hinweis");
    assert.equal((await hinweise(srv)).length, 0, "ohne brauchbare Zusammenfassung kein Hinweis");
    assert.ok(call.transcript.length > 0, "das Transkript bleibt fuer den naechsten Versuch");
  });
});

test("R7b-10: Zusammenfassungen ausgeschaltet - keine Anfrage und kein Hinweis; ein Fehlversuch wird beim Abschluss nicht wiederholt, das Transkript bleibt fuer den Minutenlauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  neuerLauf([text(JSON.stringify({ summary: "x" }))]);
  await mitServer(
    { env: { ANTHROPIC_BASE_URL: attrappe.url }, settings: { allowSummaries: false }, calls: [ENDE_ZUSTAND()] },
    async (srv) => {
      await beendeUndWarte(t, srv);
      assert.equal(anfragen.length, 0);
      assert.equal((await hinweise(srv)).length, 0);
    },
  );
  neuerLauf([ausfall(), text(JSON.stringify({ summary: "Nach Wiederholung." }))]);
  await mitServer({ env: { ANTHROPIC_BASE_URL: attrappe.url, LLM_BACKOFF_MS: "1" }, calls: [ENDE_ZUSTAND()] }, async (srv) => {
    await meldeEnde(srv);
    await srv.warteBis(t, () => srv.stdout.includes("[summary]"));
    assert.equal(anfragen.length, 1, "beim Abschluss genau eine Modellanfrage, keine sofortige Wiederholung");
    assert.equal((await hinweise(srv)).length, 0, "ohne gespeicherte Zusammenfassung kein Hinweis");
    const call = await anrufVon(srv);
    assert.notEqual(call.summary, "Nach Wiederholung.");
    assert.ok(call.transcript.length > 0, "das Transkript bleibt fuer den naechsten Versuch");
  });
});
