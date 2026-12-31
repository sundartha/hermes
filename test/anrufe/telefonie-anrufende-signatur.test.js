import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  seedCall,
  seedLaufenderAnruf,
  makeTelnyxSigner,
  nowSeconds,
  DOMESTIC_TEST_NUMBER,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const SMS_PFAD = "/v2/messages";
const EIGENE_NUMMER = "+4915199998888";
const ZIEL = "+4915112345678";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";

const signer = makeTelnyxSigner();
const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

async function starteSmsEmpfaenger() {
  const telnyx = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    if (req.url === SMS_PFAD) vermerke({ pfad: req.url, koerper: JSON.parse(body) });
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end("{}");
  });
  geoeffnet.push(() => telnyx.close());
  return telnyx;
}

const zustand = (calls) =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas", privateNumber: EIGENE_NUMMER }],
    numbers: [
      {
        id: "num_signatur",
        e164: DOMESTIC_TEST_NUMBER.e164,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    calls,
  });

const laufenderAnruf = (id, zusatz = {}) =>
  seedLaufenderAnruf({
    id,
    from: DOMESTIC_TEST_NUMBER.e164,
    to: ZIEL,
    transcript: [{ role: "caller", text: "Guten Tag", at: ANGENOMMEN_UM }],
    ...zusatz,
  });

function meldeStatus(srv, callId, status) {
  const body = new URLSearchParams({ CallStatus: status }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": signer.sign(zeit, body),
    },
    body,
  });
}

const hinweiseVon = async (srv) => (await srv.leseSpeicher()).notifications;
const anrufVon = async (srv, id) => (await srv.leseSpeicher()).calls.find((c) => c.id === id);
const hinweiseZu = async (srv, id) => (await hinweiseVon(srv)).filter(({ callId }) => callId === id);

const starteHermes = ({ calls, telnyx, env = {} }) =>
  starteHermesAufTestdatenbank({
    seed: zustand(calls),
    env: {
      SEND_SMS_SUMMARY: "true",
      TELNYX_API_BASE: telnyx.url,
      TELNYX_API_KEY: "test",
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
      ...env,
    },
  });

test("3974-1: signierte Endemeldung eines gefuehrten Anrufs liefert 200, Hinweis, keine SMS und eine Buchung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const modell = await starteGelingendesZusammenfassungsModell("Termin steht.");
  t.after(() => modell.close());
  const calls = [mitGespraech(laufenderAnruf("sig_ok"))];
  const gespraeche = await starteFertigeGespraeche(calls);
  t.after(() => gespraeche.close());
  const telnyx = await starteSmsEmpfaenger();
  const srv = await starteHermes({ calls, telnyx, env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url } });
  t.after(() => srv.stop());
  assert.equal((await meldeStatus(srv, "sig_ok", "completed")).status, HTTP_OK);
  await srv.warteBis(t, async () => (await hinweiseVon(srv)).length > 0);
  const hinweis = (await hinweiseVon(srv)).find((n) => n.title === "Neue Call Summary");
  assert.equal(hinweis.body, `Anruf bei ${ZIEL}: Termin steht.`);
  assert.equal(hinweis.callId, "sig_ok");
  assert.ok((await anrufVon(srv, "sig_ok")).billedAt);
  assert.equal((await meldeStatus(srv, "sig_ok", "completed")).status, HTTP_OK);
  assert.equal(telnyx.anfragen.length, 0);
  assert.equal((await hinweiseVon(srv)).filter((n) => n.title === "Neue Call Summary").length, 1);
});

describe("Kommt kein Gespräch zustande, erfährt der Kunde Gegenseite und Grund als Hinweis, ohne SMS", () => {
  const eigene = DOMESTIC_TEST_NUMBER.e164;
  let telnyx;
  let srv;

  before(async () => {
    telnyx = await starteSmsEmpfaenger();
    srv = await starteHermes({
      telnyx,
      calls: [
        seedCall({ id: "sig_ein", direction: "inbound", from: "+4915112345671", to: eigene }),
        seedCall({ id: "sig_besetzt", from: eigene, to: "+4915112345672" }),
        laufenderAnruf("sig_still", { to: "+4915112345673", transcript: [], summary: "Nichts." }),
      ],
    });
  });

  after(() => srv?.stop());

  for (const { fall, id, meldung, text } of [
    {
      fall: "3974-4: eingehend, niemand nimmt ab",
      id: "sig_ein",
      meldung: "no-answer",
      text: "+4915112345671 (Status: failed, Grund: niemand hat abgenommen)",
    },
    { fall: "3974-5: ausgehend, besetzt", id: "sig_besetzt", meldung: "busy", text: "+4915112345672 (Status: failed, Grund: die Leitung war besetzt)" },
    { fall: "3974-5: ausgehend, abgehoben ohne ein Wort", id: "sig_still", meldung: "completed", text: "+4915112345673 (Status: completed)" },
  ])
    test(fall, { timeout: ZEITGRENZE_MS }, async (t) => {
      assert.equal((await meldeStatus(srv, id, meldung)).status, HTTP_OK);
      await srv.warteBis(t, async () => (await hinweiseZu(srv, id)).length > 0);
      const hinweise = (await hinweiseZu(srv, id)).map(({ title, body }) => ({ title, body }));
      assert.deepEqual(hinweise, [{ title: "Anruf nicht zustande gekommen", body: text }]);
      assert.equal(telnyx.anfragen.length, 0, "keine SMS");
    });
});
