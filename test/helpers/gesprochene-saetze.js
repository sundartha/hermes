const XML_ZEICHEN = Object.freeze({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" });

const entschluessle = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (entitaet) => XML_ZEICHEN[entitaet]);

export function gesprocheneSaetze(texml) {
  return [...texml.matchAll(/<Say\b[^>]*>([\s\S]*?)<\/Say>/g)].map((treffer) => entschluessle(treffer[1]));
}

export function stimmeDerAnsage(texml) {
  return texml.match(/<Say\b[^>]*\bvoice="([^"]*)"/)?.[1];
}

const INHABER_SQL = "SELECT owner_name FROM tenant WHERE id = $1";

export async function inhaberVon(srv, mandant) {
  const { rows } = await srv.sql(INHABER_SQL, [mandant]);
  return rows[0].owner_name;
}
