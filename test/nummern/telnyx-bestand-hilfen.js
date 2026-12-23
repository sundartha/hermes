import http from "node:http";
import { BESTELLSTATUS } from "../../src/begriffe/nummern-vergabe.ts";

export const EIGENE_VERBINDUNG = "conn_eigen";
export const FREMDE_VERBINDUNG = "conn_andere_umgebung";
export const LANGE_HER = "2020-01-01T00:00:00.000Z";
export const KUNDE = "t_tageslauf_kunde";
const NUMMERN_JE_SEITE_BEI_TELNYX = 2;
const NEU_BESTELLT = "+12025550177";
const HTTP_KAPUTT = 500;

export function telnyxNummer({ id, e164 }, { verbindung = EIGENE_VERBINDUNG, gekauftAm = LANGE_HER } = {}) {
  const eintrag = { id, phone_number: e164, connection_id: verbindung };
  if (gekauftAm) Object.assign(eintrag, { purchased_at: gekauftAm, created_at: gekauftAm });
  return eintrag;
}

function telnyxAttrappe() {
  const stand = { nummern: [], kaputteSeite: null, ohneSeitenzahl: false, bestellungen: [], bestellungenKaputt: false, listenAbrufe: 0, geloescht: [], bestellt: [], schreibend: [] };
  const antworte = (res, wert, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(wert));
  };
  const listeSeite = (res, ziel) => {
    stand.listenAbrufe += 1;
    const seite = Number(ziel.searchParams.get("page[number]") ?? 1);
    if (seite === stand.kaputteSeite) return antworte(res, { errors: [{ detail: "kaputt" }] }, HTTP_KAPUTT);
    const seiten = Math.max(1, Math.ceil(stand.nummern.length / NUMMERN_JE_SEITE_BEI_TELNYX));
    const data = stand.nummern.slice((seite - 1) * NUMMERN_JE_SEITE_BEI_TELNYX, seite * NUMMERN_JE_SEITE_BEI_TELNYX);
    const meta = { page_number: seite, page_size: NUMMERN_JE_SEITE_BEI_TELNYX, total_pages: seiten, total_results: stand.nummern.length };
    if (stand.ohneSeitenzahl) delete meta.total_pages;
    return antworte(res, { data, meta });
  };
  const bestellungenZurReferenz = (res, ziel) => {
    if (stand.bestellungenKaputt) return antworte(res, { errors: [{ detail: "kaputt" }] }, HTTP_KAPUTT);
    const referenz = ziel.searchParams.get("filter[customer_reference]");
    return antworte(res, { data: stand.bestellungen.filter((bestellung) => bestellung.customer_reference === referenz) });
  };
  const wege = [
    { passt: (ziel) => ziel.pathname === "/v1/events", antwort: (res) => antworte(res, { error: { message: "kaputt" } }, HTTP_KAPUTT) },
    {
      passt: (ziel, methode) => methode === "DELETE" && ziel.pathname.startsWith("/v2/phone_numbers/"),
      antwort: (res, ziel) => {
        stand.geloescht.push(decodeURIComponent(ziel.pathname.split("/").pop()));
        return antworte(res, { data: {} });
      },
    },
    {
      passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/phone_numbers" && ziel.searchParams.has("filter[phone_number]"),
      antwort: (res, ziel) => {
        const e164 = ziel.searchParams.get("filter[phone_number]");
        return antworte(res, { data: [{ id: `pn_${e164.slice(1)}`, phone_number: e164 }] });
      },
    },
    { passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/phone_numbers", antwort: listeSeite },
    { passt: (ziel, methode) => methode === "GET" && ziel.pathname === "/v2/number_orders", antwort: bestellungenZurReferenz },
    {
      passt: (ziel, methode) => methode === "POST" && ziel.pathname === "/v2/number_orders",
      antwort: (res, _ziel, rumpf) => {
        stand.bestellt.push(JSON.parse(rumpf).customer_reference);
        return antworte(res, { data: { status: BESTELLSTATUS.ERFOLG, phone_numbers: [{ phone_number: NEU_BESTELLT }] } });
      },
    },
    { passt: (ziel) => ziel.pathname === "/v2/available_phone_numbers", antwort: (res) => antworte(res, { data: [{ phone_number: NEU_BESTELLT }] }) },
  ];
  stand.server = http.createServer((req, res) => {
    let rumpf = "";
    req.on("data", (teil) => (rumpf += teil));
    req.on("end", () => {
      if (req.method !== "GET") stand.schreibend.push(`${req.method} ${req.url}`);
      const ziel = new URL(req.url, "http://attrappe.invalid");
      const weg = wege.find((eintrag) => eintrag.passt(ziel, req.method));
      if (weg) return weg.antwort(res, ziel, rumpf);
      return antworte(res, { data: {} });
    });
  });
  return stand;
}

export async function telnyxAttrappeStarten(t) {
  const attrappe = telnyxAttrappe();
  await new Promise((fertig) => attrappe.server.listen(0, "127.0.0.1", fertig));
  t.after(() => new Promise((zu) => attrappe.server.close(zu)));
  return { attrappe, basis: `http://127.0.0.1:${attrappe.server.address().port}` };
}

export async function mandantAnlegen(db, tenantId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING`, [tenantId]);
}

export async function nummerAnlegen(db, { id, tenantId = KUNDE, e164 = null, status = "active", anbieterId = null, kaufAufgegebenAm = null }) {
  await mandantAnlegen(db, tenantId);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, kauf_aufgegeben_at) VALUES ($1, $2, $3, 'telnyx', $4, $5, $6)`,
    [id, tenantId, e164, status, anbieterId, kaufAufgegebenAm],
  );
}

export async function bindungAnlegen(db, { id, e164 }) {
  await db.query(`INSERT INTO platform_number_use (id, e164, purpose, provider) VALUES ($1, $2, 'ani_override', 'telnyx')`, [id, e164]);
}
