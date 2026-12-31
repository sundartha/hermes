import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const GLEICHZEITIGE_SERVER = 3;
const HTTP_NOT_FOUND = 404;

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-testgeheim";

const OWN_CALL_ID = "call_el_eigen";
const OWN_CONVERSATION_ID = "conv_el_eigen_1";
const ENDED_CALL_ID = "call_el_beendet";
const ENDED_CONVERSATION_ID = "conv_el_beendet_1";
const FOREIGN_TENANT_ID = "tenant_fremd";
const FOREIGN_CALL_ID = "call_el_fremd";
const FOREIGN_CONVERSATION_ID = "conv_el_fremd_1";
const INVENTED_CONVERSATION_ID = "conv_el_frei_erfunden";
const OWNER_CALL_ID = "call_el_owner";
const OWNER_CONVERSATION_ID = "conv_el_owner_1";

const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";
const ANBIETER_FRAGE = "Welche Automarke, welches Modell und Baujahr hat das Auto für die Bremsenprüfung?";
const ZUSTELLFRIST_MS = 20_000;
const GEMEINSAME_ABFRAGE = /\bxmin\b/;
const RUNDEN_NACH_DEM_VORSTELLEN = 3;
const ZEITGRENZE_MS = 120_000;

const CONSULT_ON_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
});

const SHORT_CONSULT_ENV = Object.freeze({
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

const post = (srv, body, headers = {}) =>
  abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const withToken = (srv, body, token = TOOL_TOKEN) =>
  post(srv, body, { [TOOL_TOKEN_HEADER]: token });

const callOf = async (srv, id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);
const consultCount = (call) => (Array.isArray(call.consults) ? call.consults.length : 0);

const activeCall = (overrides) => seedCall({ status: "active", maxDurationS: 300, ...overrides });

function seedOwnAndForeign(ownCall = {}) {
  return seedState({
    tenants: [{ id: FOREIGN_TENANT_ID, status: "active", ownerName: "Fremd", kycLevel: "card" }],
    calls: [
      activeCall({ id: OWN_CALL_ID, elevenlabsConversationId: OWN_CONVERSATION_ID, ...ownCall }),
      activeCall({
        id: FOREIGN_CALL_ID,
        tenantId: FOREIGN_TENANT_ID,
        elevenlabsConversationId: FOREIGN_CONVERSATION_ID,
      }),
    ],
  });
}

async function logBarrier(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(
    res.status,
    HTTP_FORBIDDEN,
    "Log-Schranke: /voice/status ohne Signatur muss 403 sein",
  );
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

describe("Rueckfrage-Webhook: Token", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("EL-CONSULT S1: fehlender/gefaelschter Tool-Token -> 403, nichts aus der Nutzlast im Protokoll, keine Zustandsaenderung", { timeout: ZEITGRENZE_MS }, async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: {
        ...CONSULT_ON_ENV,
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        SKIP_TWILIO_SIGNATURE_CHECK: "false",
        ...SHORT_CONSULT_ENV,
      },
      seed: seedOwnAndForeign(),
    });
    try {
      const body = { conversation_id: OWN_CONVERSATION_ID, question: QUESTION };

      const angriffe = {
        "kein Header": undefined,
        "leerer Header": "",
        "falscher Token": "voellig-anderer-token",
        "Token als Praefix": TOOL_TOKEN.slice(0, TOOL_TOKEN.length - 1),
        "Token mit Anhang": `${TOOL_TOKEN}x`,
        "Token in Grossbuchstaben": TOOL_TOKEN.toUpperCase(),
      };
      for (const [name, token] of Object.entries(angriffe)) {
        await ctx.test(`${name} -> 403`, async () => {
          const res =
            token === undefined ? post(srv, body) : post(srv, body, { [TOOL_TOKEN_HEADER]: token });
          assert.equal((await res).status, HTTP_FORBIDDEN);
        });
      }

      await ctx.test("kein Consult entstanden (keine Wirkung, keine Zustandsaenderung)", async () => {
        assert.equal(consultCount(await callOf(srv, OWN_CALL_ID)), 0);
        assert.equal(consultCount(await callOf(srv, FOREIGN_CALL_ID)), 0);
      });

      await ctx.test("keine Protokollzeile traegt die Rueckfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
        await logBarrier(t, srv);
        assert.ok(!srv.stdout.includes(QUESTION), `Rueckfrage im Log:\n${srv.stdout}`);
      });
    } finally {
      await srv.stop();
    }

    const offen = await starteHermesAufTestdatenbank({
      env: { ...CONSULT_ON_ENV, ELEVENLABS_TOOL_TOKEN: "", ...SHORT_CONSULT_ENV },
      seed: seedOwnAndForeign(),
    });
    try {
      await ctx.test("ELEVENLABS_TOOL_TOKEN leer -> jeder Aufruf 403 (nie offen)", async () => {
        const mitToken = await withToken(offen, {
          conversation_id: OWN_CONVERSATION_ID,
          question: QUESTION,
        });
        assert.equal(mitToken.status, HTTP_FORBIDDEN);
        const ohneToken = await post(offen, {
          conversation_id: OWN_CONVERSATION_ID,
          question: QUESTION,
        });
        assert.equal(ohneToken.status, HTTP_FORBIDDEN);
        assert.equal(consultCount(await callOf(offen, OWN_CALL_ID)), 0);
      });
    } finally {
      await offen.stop();
    }
  });
});

describe("Rueckfrage-Webhook: fremde Anrufe", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("EL-CONSULT S2: fremde bzw. erfundene conversation_id -> 404, kein Zugriff auf einen fremden Anruf", async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...CONSULT_ON_ENV, ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, ...SHORT_CONSULT_ENV },
      seed: {
        ...seedState({
          tenants: [{ id: FOREIGN_TENANT_ID, status: "active", ownerName: "Fremd", kycLevel: "card" }],
          calls: [
            activeCall({ id: OWN_CALL_ID, elevenlabsConversationId: OWN_CONVERSATION_ID }),
            activeCall({
              id: FOREIGN_CALL_ID,
              tenantId: FOREIGN_TENANT_ID,
              elevenlabsConversationId: FOREIGN_CONVERSATION_ID,
            }),
            seedCall({
              id: ENDED_CALL_ID,
              elevenlabsConversationId: ENDED_CONVERSATION_ID,
              status: "completed",
              endedAt: new Date().toISOString(),
            }),
          ],
        }),
      },
    });
    try {
      await ctx.test("frei erfundene Kennung -> 404 (kein Existenz-Leck)", async () => {
        const res = await withToken(srv, {
          conversation_id: INVENTED_CONVERSATION_ID,
          question: QUESTION,
        });
        assert.equal(res.status, HTTP_NOT_FOUND);
      });

      await ctx.test("fehlende Kennung -> 404", async () => {
        assert.equal((await withToken(srv, { question: QUESTION })).status, HTTP_NOT_FOUND);
      });

      await ctx.test(
        "Kennung eines BEENDETEN Anrufs -> 404 (nur laufende Anrufe sind bindbar)",
        async () => {
          const res = await withToken(srv, {
            conversation_id: ENDED_CONVERSATION_ID,
            question: QUESTION,
          });
          assert.equal(res.status, HTTP_NOT_FOUND);
          assert.equal(consultCount(await callOf(srv, ENDED_CALL_ID)), 0);
        },
      );

      await ctx.test("kein anderer laufender Anruf hat eine Rueckfrage erhalten", async () => {
        assert.equal(consultCount(await callOf(srv, OWN_CALL_ID)), 0, "eigener Anruf unberuehrt");
        assert.equal(consultCount(await callOf(srv, FOREIGN_CALL_ID)), 0, "fremder Anruf unberuehrt");
        assert.equal(
          (await callOf(srv, FOREIGN_CALL_ID)).tenantId,
          FOREIGN_TENANT_ID,
          "Mandant unveraendert",
        );
      });

      await ctx.test("Gegenprobe: dieselbe Route nimmt die EIGENE Kennung an", async () => {
        const res = await withToken(srv, {
          conversation_id: OWN_CONVERSATION_ID,
          question: QUESTION,
        });
        assert.ok(res.ok, `2xx erwartet, war ${res.status} - dann misst der 404 oben nichts`);
      });
    } finally {
      await srv.stop();
    }
  });
});

describe("Rueckfrage-Webhook: Protokoll", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("EL-CONSULT S4: Nutzlast mit Rufnummer + Gespraechsinhalt taucht in KEINER Protokollzeile auf", { timeout: ZEITGRENZE_MS }, async (t) => {
    const PII_NUMMER = "+4915199887766";
    const PII_INHALT = "Frau Sommer sagt, die Rechnung 4711 sei seit Mai offen";
    const PII_FRAGE = `Soll ich ${PII_NUMMER} zurueckrufen? ${PII_INHALT}`;

    const srv = await starteHermesAufTestdatenbank({
      env: {
        ...CONSULT_ON_ENV,
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        SKIP_TWILIO_SIGNATURE_CHECK: "false",
        ...SHORT_CONSULT_ENV,
      },
      seed: seedOwnAndForeign(),
    });
    try {
      const angenommen = await withToken(srv, {
        conversation_id: OWN_CONVERSATION_ID,
        question: PII_FRAGE,
        caller_number: PII_NUMMER,
      });
      assert.ok(
        angenommen.ok,
        `2xx erwartet, war ${angenommen.status} - Nutzlast erreichte keinen Handler`,
      );
      await post(srv, {
        conversation_id: OWN_CONVERSATION_ID,
        question: PII_FRAGE,
        caller_number: PII_NUMMER,
      });

      await logBarrier(t, srv);
      for (const [name, marker] of Object.entries({
        Rufnummer: PII_NUMMER,
        Gespraechsinhalt: PII_INHALT,
        Rueckfrage: PII_FRAGE,
      })) {
        assert.ok(!srv.stdout.includes(marker), `${name} steht im Protokoll:\n${srv.stdout}`);
      }
    } finally {
      await srv.stop();
    }
  });
});

describe("Rueckfrage-Webhook: Gutfall und Betreiber-Anruf", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("EL-CONSULT Gutfall: die erste Rueckfrage eines abgehobenen ausgehenden Anrufs wird angenommen und steht wortgleich nur an diesem Anruf", async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: {
        ...CONSULT_ON_ENV,
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        ...SHORT_CONSULT_ENV,
      },
      seed: seedOwnAndForeign({ direction: "outbound", answeredAt: new Date().toISOString() }),
    });
    try {
      const res = await withToken(srv, {
        question: ANBIETER_FRAGE,
        conversation_id: OWN_CONVERSATION_ID,
      });

      await ctx.test("kein Gate hat gesperrt (2xx)", async () => {
        assert.ok(
          res.ok,
          `angenommen (2xx) erwartet, war ${res.status}: ${await res.clone().text()}`,
        );
      });

      await ctx.test("die Rueckfrage haengt am eigenen Anruf - und nur dort", async () => {
        assert.equal(consultCount(await callOf(srv, OWN_CALL_ID)), 1, "Consult am gebundenen Anruf");
        assert.equal(consultCount(await callOf(srv, FOREIGN_CALL_ID)), 0, "fremder Anruf unberuehrt");
      });

      await ctx.test("die Frage steht wortgleich in der Rueckfrage", async () => {
        const [rueckfrage] = (await callOf(srv, OWN_CALL_ID)).consults;
        assert.deepEqual(rueckfrage.questions, [ANBIETER_FRAGE]);
      });
    } finally {
      await srv.stop();
    }
  });

  test("EL-CONSULT S5: Holt niemand die Rueckfrage ab, wartet der Agent bis zur Zustellfrist und bekommt dann timeout mit not_delivered, auch wenn der Auftraggeber selbst am Telefon ist", { timeout: ZEITGRENZE_MS }, async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...CONSULT_ON_ENV, ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, EL_CONSULT_DELIVERY_MS: String(ZUSTELLFRIST_MS) },
      seed: seedState({
        calls: [
          activeCall({ id: OWN_CALL_ID, elevenlabsConversationId: OWN_CONVERSATION_ID }),
          activeCall({ id: OWNER_CALL_ID, elevenlabsConversationId: OWNER_CONVERSATION_ID, calleeIsOwner: true }),
        ],
      }),
    });
    try {
      await uhrAnhalten(srv);
      for (const [name, callId, conversationId] of [
        ["Anruf an den Auftraggeber selbst", OWNER_CALL_ID, OWNER_CONVERSATION_ID],
        ["Anruf an einen Dritten", OWN_CALL_ID, OWN_CONVERSATION_ID],
      ]) {
        await ctx.test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
          let beantwortet = false;
          const abruf = withToken(srv, { conversation_id: conversationId, question: QUESTION }).finally(() => {
            beantwortet = true;
          });
          await srv.warteBis(t, () => beantwortet || srv.stdout.includes(`[consult-raised] gestellt call=${callId}`));

          await uhrVorstellen(srv, ZUSTELLFRIST_MS - 1);
          const runden = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, callId);
          await srv.warteBis(t, async () => beantwortet || (await srv.anfragen.gezaehlt(runden)) >= RUNDEN_NACH_DEM_VORSTELLEN);
          assert.equal(beantwortet, false, "1 ms vor der Zustellfrist wartet der Agent noch auf die Antwort");

          await uhrVorstellen(srv, 1);
          const antwort = await abruf;
          assert.equal(antwort.status, HTTP_OK);
          const { status, reason } = await antwort.json();
          assert.deepEqual({ status, reason }, { status: "timeout", reason: "not_delivered" });
          const rueckfragen = (await callOf(srv, callId)).consults;
          assert.deepEqual(
            rueckfragen.map((rueckfrage) => [rueckfrage.questions, rueckfrage.status, rueckfrage.timeoutReason]),
            [[[QUESTION], "timed_out", "not_delivered"]],
            "die Rueckfrage steht einmal und mit ihrem Grund am Anruf",
          );
        });
      }
    } finally {
      await srv.stop();
    }
  });
});

describe("Rueckfrage-Webhook: Nutzlast aus der Hand gegeben", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("EL-CONSULT 3479-5a: conversation_id und Koerper aus der Hand gegeben -> 404, keine Rueckfrage", async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...CONSULT_ON_ENV, ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, ...SHORT_CONSULT_ENV },
      seed: seedOwnAndForeign(),
    });
    try {
      for (const [name, body] of [
        ["conversation_id Zahl", { conversation_id: 42, question: QUESTION }],
        ["conversation_id Liste", { conversation_id: [OWN_CONVERSATION_ID], question: QUESTION }],
        ["conversation_id null", { conversation_id: null, question: QUESTION }],
        ["conversation_id leer", { conversation_id: "", question: QUESTION }],
        ["Koerper als Liste", [{ conversation_id: OWN_CONVERSATION_ID, question: QUESTION }]],
      ]) {
        await ctx.test(`${name} -> 404`, async () => {
          const res = await withToken(srv, body);
          assert.equal(res.status, HTTP_NOT_FOUND);
          assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
        });
      }
      assert.equal(consultCount(await callOf(srv, OWN_CALL_ID)), 0);
    } finally {
      await srv.stop();
    }
  });

  test("EL-CONSULT 3479-5b: ohne eine Frage als Text auf oberster Ebene -> 400 keine_frage, keine Rueckfrage", async (ctx) => {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...CONSULT_ON_ENV, ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, ...SHORT_CONSULT_ENV },
      seed: seedOwnAndForeign(),
    });
    try {
      for (const [name, nutzlast] of [
        ["question Zahl", { question: 42 }],
        ["question Liste", { question: [QUESTION] }],
        ["question Objekt", { question: { text: QUESTION } }],
        ["question true", { question: true }],
        ["question null", { question: null }],
        ["question leer", { question: "" }],
        ["question Leerraum", { question: "   \n\t " }],
        ["question fehlt", {}],
        ["question im parameters-Umschlag", { tool_name: "get_consult", parameters: { question: QUESTION } }],
      ]) {
        await ctx.test(`${name} -> 400`, async () => {
          const res = await withToken(srv, { conversation_id: OWN_CONVERSATION_ID, ...nutzlast });
          assert.equal(res.status, 400);
          assert.deepEqual(await res.json(), { error: "keine_frage" });
        });
      }
      assert.equal(consultCount(await callOf(srv, OWN_CALL_ID)), 0);
    } finally {
      await srv.stop();
    }
  });
});
