const PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau, beschreibung)
  SELECT land, zielvorwahl, coalesce(herkunft, '{}'), "mikroUsd", false, coalesce(beschreibung, '')
  FROM jsonb_to_recordset($1::jsonb) AS preis(land text, zielvorwahl text, herkunft text[], "mikroUsd" bigint, beschreibung text)`;
const FRISCH_GEPRUEFT_SQL = "INSERT INTO telnyx_preisliste (link, zeilen) VALUES ('https://preisliste.invalid/saat.csv', $1)";

export const LEERE_PREISLISTE = Object.freeze([
  { text: "DELETE FROM telnyx_preis", werte: [] },
  { text: "DELETE FROM telnyx_preisliste", werte: [] },
]);

export const preislisteSaat = (preise) => [
  ...LEERE_PREISLISTE,
  { text: PREISE_SQL, werte: [JSON.stringify(preise)] },
  { text: FRISCH_GEPRUEFT_SQL, werte: [preise.length] },
];

const UEBERALL_FAKTOR_1 = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((zielvorwahl) => ({ land: "XX", zielvorwahl, mikroUsd: 10_000 }));
const FESTE_PREISE = [
  ...UEBERALL_FAKTOR_1,
  { land: "IT", zielvorwahl: "39333", mikroUsd: 250_100 },
  { land: "DE", zielvorwahl: "491511", mikroUsd: 40_100 },
];

export async function saeeFestePreisliste(sql) {
  for (const { text, werte } of preislisteSaat(FESTE_PREISE)) await sql(text, werte);
}

export async function leerePreisliste(sql) {
  for (const { text, werte } of LEERE_PREISLISTE) await sql(text, werte);
}
