import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makeTelnyxSigner, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannUmgebung } from "./el-bein-attrappe.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";

export const PRIVATE_NUMMER = "+4915112997422";
export const WERKZEUG_GEHEIMNIS = "werkzeug-geheimnis-9974";
export const NEUER_WEG = { OUTBOUND_WEG: "elevenlabs", TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_9974" };

export const EIGENE_NUMMER = "+4915112997400";
export const EIGENE_KENNUNG = "phnum_eigen_9974";

export const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
export const AUFTRAG_SCHON_ERTEILT_SQL = [
  `CREATE FUNCTION weg_schon_gewaehlt() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
     NEW.cost_profile := 'telnyx_outbound_el_waehlt';
     RETURN NEW; END $f$`,
  "CREATE TRIGGER weg_schon_gewaehlt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION weg_schon_gewaehlt()",
  `CREATE FUNCTION start_schon_versucht() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES (NEW.id, NEW.tenant_id, clock_timestamp());
     RETURN NULL; END $f$`,
  "CREATE TRIGGER start_schon_versucht AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION start_schon_versucht()",
];

const OHNE_KUNDEN = { saat: { tenants: [], numbers: [], profiles: {} } };

export async function starteHermes(t, { env, calls = [], startantwort, gespraeche, fertigeGespraeche, gespraechsantwort, nummernantworten, auflegeantworten, agent, kunden = OHNE_KUNDEN }) {
  const anbieter = await starteAnrufstartAttrappe({ t, gespraechskennung: "conv_1", startantwort, gespraeche, fertigeGespraeche, gespraechsantwort, nummernantworten, auflegeantworten, agent });
  t.after(() => anbieter.schliessen());
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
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
