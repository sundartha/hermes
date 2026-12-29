const PREISE_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau)
  SELECT land, zielvorwahl, '{}', "mikroUsd", false
  FROM jsonb_to_recordset($1::jsonb) AS preis(land text, zielvorwahl text, "mikroUsd" bigint)`;
const FRISCH_GEPRUEFT_SQL = "INSERT INTO telnyx_preisliste (link, zeilen) VALUES ('https://preisliste.invalid/saat.csv', $1)";

export const preislisteSaat = (preise) => [
  { text: PREISE_SQL, werte: [JSON.stringify(preise)] },
  { text: FRISCH_GEPRUEFT_SQL, werte: [preise.length] },
];
