import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";

const LISTE_PFAD = "/v1/convai/phone-numbers";
const HTTP_OK = 200;
const AGENT = "agent_nummernkonto";
export const KONTO_SCHLUESSEL = "schluessel-nummernkonto";
export const LISTE_ABFRAGEN = "GET liste";

export const TRUNK_BENUTZER = "trunk-benutzer-erfunden";

export const vorhandenerAusgang = (abweichung = {}) => ({
  address: "sip.telnyx.com",
  transport: "tcp",
  media_encryption: "disabled",
  enabled_codecs: ["PCMU/8000"],
  has_auth_credentials: true,
  username: TRUNK_BENUTZER,
  ...abweichung,
});

export const nummernEintrag = (kennung, e164, abweichung = {}) => ({
  phone_number_id: kennung,
  phone_number: e164,
  assigned_agent: { agent_id: AGENT },
  outbound_trunk: vorhandenerAusgang(),
  inbound_trunk: { has_auth_credentials: true, username: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER, allowed_numbers: [e164] },
  ...abweichung,
});

export const falscherSipBenutzer = (e164) => ({
  inbound_trunk: { has_auth_credentials: true, username: "falscher-sip-benutzer", allowed_numbers: [e164] },
});

const trunkSicht = ({ credentials, ...einstellungen }) => ({
  ...einstellungen,
  has_auth_credentials: Boolean(credentials),
  username: credentials?.username ?? null,
});

function geaendert(eintrag, { inbound_trunk_config: eingang, outbound_trunk_config: ausgang }) {
  return {
    ...eintrag,
    ...(eingang && { inbound_trunk: { wait_for_ack: false, ...trunkSicht(eingang) } }),
    ...(ausgang && { outbound_trunk: trunkSicht(ausgang) }),
  };
}

export async function starteNummernkonto(t, { liste = [], einzeln = {}, beantworteListe, aenderungStatus = HTTP_OK, nachlesenStatus = HTTP_OK, statusJeKennung = {} }) {
  const eintraege = new Map([...liste.map((eintrag) => [String(eintrag.phone_number_id), eintrag]), ...Object.entries(einzeln)]);
  const geaenderte = new Map();
  const aenderungen = [];
  const beiElevenLabs = (kennung) => geaenderte.get(kennung) ?? eintraege.get(kennung);
  const listeJetzt = () => liste.map((eintrag) => geaenderte.get(String(eintrag.phone_number_id)) ?? eintrag);
  const statusVon = (kennung) => ({ aendern: aenderungStatus, nachlesen: nachlesenStatus, ...statusJeKennung[kennung] });
  const lies = (kennung) => (geaenderte.has(kennung) ? [statusVon(kennung).nachlesen, beiElevenLabs(kennung)] : [HTTP_OK, beiElevenLabs(kennung)]);
  const aendere = (kennung, body) => {
    const koerper = JSON.parse(body);
    aenderungen.push({ kennung, koerper });
    const { aendern: status } = statusVon(kennung);
    if (status !== HTTP_OK) return [status, { detail: body }];
    geaenderte.set(kennung, geaendert(beiElevenLabs(kennung), koerper));
    return [HTTP_OK, beiElevenLabs(kennung)];
  };
  const attrappe = await starteAnbieterServer(({ req, res, body, vermerke }) => {
    const antworte = (status, inhalt) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(inhalt));
    if (!req.url.startsWith(LISTE_PFAD)) return antworte(404, {});
    const kennung = decodeURIComponent(req.url.slice(LISTE_PFAD.length + 1));
    vermerke(`${req.method} ${kennung || "liste"}`);
    if (!kennung) return beantworteListe ? beantworteListe(res, req) : antworte(200, listeJetzt());
    const eintrag = beiElevenLabs(kennung);
    if (typeof eintrag === "number") return antworte(eintrag, {});
    if (!eintrag) return antworte(404, {});
    return antworte(...(req.method === "PATCH" ? aendere(kennung, body) : lies(kennung)));
  });
  t.after(() => attrappe.close());
  const umgebung = {
    ELEVENLABS_INBOUND_ENABLED: "true",
    ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ELEVENLABS_API_KEY: KONTO_SCHLUESSEL,
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_ID: AGENT,
  };
  return { anfragen: attrappe.anfragen, aenderungen, beiElevenLabs, umgebung };
}
