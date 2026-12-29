import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makeTelnyxSigner, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannUmgebung } from "./el-bein-attrappe.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";

export const PRIVATE_NUMMER = "+4915112997422";
export const WERKZEUG_GEHEIMNIS = "werkzeug-geheimnis-9974";
export const NEUER_WEG = { OUTBOUND_WEG: "elevenlabs", TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_9974" };

export const EIGENE_NUMMER = "+4915112997400";
export const EIGENE_KENNUNG = "phnum_eigen_9974";

const OHNE_KUNDEN = { saat: { tenants: [], numbers: [], profiles: {} } };

export async function starteHermes(t, { env, calls = [], startantwort, gespraeche, fertigeGespraeche, gespraechsantwort, nummernantworten, auflegeantworten, agent, kunden = OHNE_KUNDEN }) {
  const anbieter = await starteAnrufstartAttrappe({ t, gespraechskennung: "conv_1", startantwort, gespraeche, fertigeGespraeche, gespraechsantwort, nummernantworten, auflegeantworten, agent });
  t.after(() => anbieter.schliessen());
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer, publicUrl: "https://agent.test", kennung: "9974" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
      ...kunden.env,
      ...env,
    },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: "Jonas", privateNumber: PRIVATE_NUMMER }, ...kunden.saat.tenants],
      numbers: kunden.saat.numbers,
      profiles: kunden.saat.profiles,
      calls,
    }),
    ownerNumber: { e164: EIGENE_NUMMER, provider: "telnyx", providerAgentPhoneNumberId: EIGENE_KENNUNG },
  });
  t.after(() => srv.stop());
  return { srv, anbieter, signer };
}
