import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-lookup-token-testgeheim";

const OWN_CALL_ID = "call_el_lookup_eigen";
const OWN_CONVERSATION_ID = "conv_el_lookup_eigen_1";
const ENDED_CALL_ID = "call_el_lookup_beendet";
const ENDED_CONVERSATION_ID = "conv_el_lookup_beendet_1";
const FOREIGN_TENANT_ID = "tenant_fremd";
const INBOUND_CALL_ID = "call_el_lookup_inbound";
const INBOUND_CONVERSATION_ID = "conv_el_lookup_inbound_1";
const FOREIGN_CALL_ID = "call_el_lookup_fremd";
const FOREIGN_CONVERSATION_ID = "conv_el_lookup_fremd_1";
const INVENTED_CONVERSATION_ID = "conv_el_lookup_erfunden";

const QUERY = "opening hours Grove Street Auto Repair Portland";
const FACT_TITLE = "Grove Street Auto Repair";
const FACT_TEXT = "Open Monday to Friday, 8am to 6pm";
const EXA_DELAY_BEYOND_TIMEOUT_MS = 6500;

const LOOKUP_ON_ENV = Object.freeze({
  EXA_API_KEY: "exa-test-key",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  MULTI_TENANT: "true",
});

const post = (srv, body, { headers = {}, wartezeit } = {}) =>
  abrufMitFrist(
    `${srv.localUrl}${LOOKUP_PATH}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    wartezeit,
  );

const withToken = (srv, body, token = TOOL_TOKEN) =>
  post(srv, body, { headers: { [TOOL_TOKEN_HEADER]: token } });

const callOf = async (srv, id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);
const lookupLogOf = (call) => (Array.isArray(call.lookupLog) ? call.lookupLog : []);
const usageCostOf = async (srv, tenantId) => {
  const bucket = (await srv.leseSpeicher()).usage?.[tenantId];
  return bucket?.costCents ?? 0;
};

const activeCall = (overrides) => seedCall({ status: "active", maxDurationS: 300, ...overrides });

function seedOwnAndForeign(extra = {}) {
  return {
    ...seedState({
      tenants: [{ id: FOREIGN_TENANT_ID }],
      calls: [
        activeCall({ id: OWN_CALL_ID, elevenlabsConversationId: OWN_CONVERSATION_ID }),
        activeCall({
          id: FOREIGN_CALL_ID,
          tenantId: FOREIGN_TENANT_ID,
          elevenlabsConversationId: FOREIGN_CONVERSATION_ID,
        }),
        seedCall({
          id: ENDED_CALL_ID,
          status: "completed",
          elevenlabsConversationId: ENDED_CONVERSATION_ID,
        }),
        activeCall({
          id: INBOUND_CALL_ID,
          direction: "inbound",
          elevenlabsConversationId: INBOUND_CONVERSATION_ID,
        }),
      ],
    }),
    ...extra,
  };
}

async function startExaFake() {
  const requests = [];
  const mode = { delayMs: 0 };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push({ url: req.url, body: JSON.parse(raw || "{}") });
      const antwort = () => {
        res.writeHead(HTTP_OK, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ results: [{ title: FACT_TITLE, url: "https://x.invalid", highlights: [FACT_TEXT] }] }),
        );
      };
      if (mode.delayMs > 0) setTimeout(antwort, mode.delayMs);
      else antwort();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    delay: (ms) => {
      mode.delayMs = ms;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function withLookupServer({ env = {}, seed = seedOwnAndForeign() } = {}, run) {
  const exa = await startExaFake();
  try {
    const srv = await starteHermesAufPglite({ env: { ...LOOKUP_ON_ENV, EXA_API_BASE: exa.url, ...env }, seed });
    try {
      return await run({ srv, exa });
    } finally {
      await srv.stop();
    }
  } finally {
    await exa.close();
  }
}

async function logBarrier(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

test("EL-LOOKUP L1: fehlender/gefaelschter Token -> 403, kein Suchdienst-Aufruf, nichts aus der Nutzlast im Protokoll", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await withLookupServer({}, async ({ srv, exa }) => {
    const body = { conversation_id: OWN_CONVERSATION_ID, query: QUERY };
    const angriffe = {
      "kein Header": undefined,
      "leerer Header": "",
      "falscher Token": "voellig-anderer-token",
      "Token als Praefix": TOOL_TOKEN.slice(0, TOOL_TOKEN.length - 1),
      "Token mit Anhang": `${TOOL_TOKEN}x`,
    };
    for (const [name, token] of Object.entries(angriffe)) {
      await ctx.test(`${name} -> 403`, async () => {
        const res = token === undefined ? post(srv, body) : withToken(srv, body, token);
        assert.equal((await res).status, HTTP_FORBIDDEN);
      });
    }
    await ctx.test("leerer ELEVENLABS_TOOL_TOKEN am Server lehnt JEDEN Aufruf ab (Empty-Secret-Trap)", async () => {
      const leer = await starteHermesAufPglite({
        env: { ...LOOKUP_ON_ENV, ELEVENLABS_TOOL_TOKEN: "", EXA_API_BASE: exa.url },
        seed: seedOwnAndForeign(),
      });
      try {
        const res = await abrufMitFrist(`${leer.localUrl}${LOOKUP_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: "" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, HTTP_FORBIDDEN);
      } finally {
        await leer.stop();
      }
    });
    await ctx.test("keine Wirkung: kein Protokoll-Eintrag, kein Suchdienst-Aufruf, keine Gebuehr", async () => {
      assert.equal(lookupLogOf(await callOf(srv, OWN_CALL_ID)).length, 0);
      assert.equal(exa.requests.length, 0);
      assert.equal(await usageCostOf(srv, BOOTSTRAP_TENANT_ID), 0);
    });
    await ctx.test("keine Protokollzeile traegt die Query (Regel 4)", { timeout: ZEITGRENZE_MS }, async (t) => {
      await logBarrier(t, srv);
      assert.ok(!srv.stdout.includes(QUERY), `Query im Log:\n${srv.stdout}`);
    });
  });
});

test("EL-LOOKUP L2: erfundene Kennung und beendeter Anruf -> 404, kein Suchdienst-Aufruf", async (ctx) => {
  await withLookupServer({}, async ({ srv, exa }) => {
    for (const [name, kennung] of [
      ["erfundene Kennung", INVENTED_CONVERSATION_ID],
      ["beendeter Anruf", ENDED_CONVERSATION_ID],
    ]) {
      await ctx.test(`${name} -> 404 kein_laufender_anruf`, async () => {
        const res = await withToken(srv, { conversation_id: kennung, query: QUERY });
        assert.equal(res.status, HTTP_NOT_FOUND);
        assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
      });
    }
    assert.equal(exa.requests.length, 0);
  });
});

const TARIF_TENANT_ID = "tenant_tarif";
const TARIF_CALL_ID = "call_el_lookup_tarif";
const TARIF_CONVERSATION_ID = "conv_el_lookup_tarif_1";
const GEBUEHR_JE_SUCHE_CENTS = 1;

function seedMitTarif(tarif) {
  const basis = seedOwnAndForeign();
  return {
    ...basis,
    tenants: [...basis.tenants, { id: TARIF_TENANT_ID, status: "active" }],
    calls: [
      ...basis.calls,
      activeCall({ id: TARIF_CALL_ID, tenantId: TARIF_TENANT_ID, elevenlabsConversationId: TARIF_CONVERSATION_ID }),
    ],
    profiles: { ...basis.profiles, [TARIF_TENANT_ID]: planProfileFor(tarif) },
  };
}

async function sucheLiefertTreffer(srv, exa, { conversationId, tenantId }) {
  const res = await withToken(srv, { conversation_id: conversationId, query: QUERY });
  assert.equal(res.status, HTTP_OK, `Kunde ohne Sonderrecht muss nachschlagen koennen: ${await res.clone().text()}`);
  const antwort = await res.json();
  assert.equal(antwort.status, "ok");
  assert.ok(antwort.answer.includes(FACT_TEXT), `Antwort traegt den Treffer: ${antwort.answer}`);
  assert.equal(exa.requests.length, 1, "genau eine Anfrage beim Suchdienst");
  assert.equal(await usageCostOf(srv, tenantId), GEBUEHR_JE_SUCHE_CENTS, "genau 1 Cent beim Mandanten gebucht");
}

for (const tarif of ["starter", "business"]) {
  test(`EL-LOOKUP L3 (#8549): Konto mit Tarif ${tarif} schlaegt im ausgehenden Anruf nach -> 200 ok mit Treffer, eine Suchanfrage, 1 Cent`, async () => {
    await withLookupServer({ seed: seedMitTarif(tarif) }, async ({ srv, exa }) => {
      await sucheLiefertTreffer(srv, exa, { conversationId: TARIF_CONVERSATION_ID, tenantId: TARIF_TENANT_ID });
    });
  });
}

test("EL-LOOKUP L3a (#8549): gespeichertes Profil traegt noch allowLookup: false -> die Suche laeuft trotzdem", async () => {
  await withLookupServer({ seed: seedMitTarif("starter") }, async ({ srv, exa }) => {
    await srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [
      TARIF_TENANT_ID,
      JSON.stringify({ allowLookup: false }),
    ]);
    const [{ data }] = (await srv.sql("SELECT data FROM profile WHERE tenant_id = $1", [TARIF_TENANT_ID])).rows;
    assert.equal(data.allowLookup, false, "Vorbedingung: der alte Wert steht in der Tabelle profile");
    await sucheLiefertTreffer(srv, exa, { conversationId: TARIF_CONVERSATION_ID, tenantId: TARIF_TENANT_ID });
  });
});

test("EL-LOOKUP L3d (#8549): Konto ganz ohne gespeichertes Profil schlaegt ebenfalls nach", async () => {
  await withLookupServer({}, async ({ srv, exa }) => {
    await sucheLiefertTreffer(srv, exa, { conversationId: FOREIGN_CONVERSATION_ID, tenantId: FOREIGN_TENANT_ID });
  });
});

test("EL-LOOKUP L3c (B2-ROTPROBE, Sicherheitskern): INBOUND-Anruf -> 404 (einheitlicher Grund seit SEC-P4), die Rede eines fremden Anrufers erreicht NIE den Suchdienst", async () => {
  await withLookupServer({}, async ({ srv, exa }) => {
    const res = await withToken(srv, { conversation_id: INBOUND_CONVERSATION_ID, query: QUERY });
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
    assert.equal(exa.requests.length, 0);
    const ok = await withToken(srv, { conversation_id: OWN_CONVERSATION_ID, query: QUERY });
    assert.equal(ok.status, HTTP_OK);
  });
});

test("EL-LOOKUP L3b (#8549): ohne EXA_API_KEY -> 404, auch fuer den Owner (fail-closed), nichts beim Suchdienst, nichts gebucht", async () => {
  await withLookupServer({ env: { EXA_API_KEY: "" } }, async ({ srv, exa }) => {
    const res = await withToken(srv, { conversation_id: OWN_CONVERSATION_ID, query: QUERY });
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
    assert.equal(exa.requests.length, 0);
    assert.equal(await usageCostOf(srv, BOOTSTRAP_TENANT_ID), 0);
  });
});

test("EL-LOOKUP L9 (B2, zu langsam): Suchdienst antwortet nach der Frist -> no_results mit Weiterred-Text, Gebuehr trotzdem gebucht", async () => {
  await withLookupServer({}, async ({ srv, exa }) => {
    exa.delay(EXA_DELAY_BEYOND_TIMEOUT_MS);
    const res = await post(
      srv,
      { conversation_id: OWN_CONVERSATION_ID, query: QUERY },
      {
        headers: { [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
        wartezeit: { wartezeitMs: EXA_DELAY_BEYOND_TIMEOUT_MS },
      },
    );
    assert.equal(res.status, HTTP_OK);
    const antwort = await res.json();
    assert.equal(antwort.status, "no_results");
    assert.ok(antwort.answer.length > 0, "Weiterred-Text statt Haengen");
    const log = lookupLogOf(await callOf(srv, OWN_CALL_ID));
    assert.equal(log.length, 1);
    assert.equal(log[0].ok, false);
    assert.ok(
      await usageCostOf(srv, BOOTSTRAP_TENANT_ID) > 0,
      "eine ausgeloeste Suche ist bezahlt, auch wenn die Antwort nie ankommt",
    );
  });
});
