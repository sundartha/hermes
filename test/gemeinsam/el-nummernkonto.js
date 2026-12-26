import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";

const LISTE_PFAD = "/v1/convai/phone-numbers";
const AGENT = "agent_nummernkonto";
export const KONTO_SCHLUESSEL = "schluessel-nummernkonto";
export const LISTE_ABFRAGEN = "GET liste";

export const nummernEintrag = (kennung, e164, abweichung = {}) => ({
  phone_number_id: kennung,
  phone_number: e164,
  assigned_agent: { agent_id: AGENT },
  outbound_trunk: { address: "sip.telnyx.com" },
  inbound_trunk: { has_auth_credentials: true, username: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER, allowed_numbers: [e164] },
  ...abweichung,
});

export const falscherSipBenutzer = (e164) => ({
  inbound_trunk: { has_auth_credentials: true, username: "falscher-sip-benutzer", allowed_numbers: [e164] },
});

function geaendert(eintrag, koerper) {
  const { credentials, allowed_numbers: erlaubt } = JSON.parse(koerper).inbound_trunk_config;
  return { ...eintrag, inbound_trunk: { has_auth_credentials: true, username: credentials.username, allowed_numbers: erlaubt } };
}

export async function starteNummernkonto(t, { liste = [], einzeln = {}, beantworteListe }) {
  const eintraege = new Map([...liste.map((eintrag) => [String(eintrag.phone_number_id), eintrag]), ...Object.entries(einzeln)]);
  const attrappe = await starteAnbieterServer(({ req, res, body, vermerke }) => {
    const antworte = (status, inhalt) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(inhalt));
    if (!req.url.startsWith(LISTE_PFAD)) return antworte(404, {});
    const kennung = decodeURIComponent(req.url.slice(LISTE_PFAD.length + 1));
    vermerke(`${req.method} ${kennung || "liste"}`);
    if (!kennung) return beantworteListe ? beantworteListe(res, req) : antworte(200, liste);
    const eintrag = eintraege.get(kennung);
    if (typeof eintrag === "number") return antworte(eintrag, {});
    if (!eintrag) return antworte(404, {});
    if (req.method === "PATCH") eintraege.set(kennung, geaendert(eintrag, body));
    return antworte(200, eintraege.get(kennung));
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
  return { anfragen: attrappe.anfragen, umgebung };
}
