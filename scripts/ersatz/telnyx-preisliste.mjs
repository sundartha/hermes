import { antworteJson, HTTP_OK } from "./hilfe.mjs";

export const TARIFE_PFAD = "/v2/tariffs";
export const PREISLISTE_PFAD = "/telnyx/preisliste.csv";

const EWR = "30,31,32,33,34,351,352,353,354,356,357,358,359,36,370,371,372,385,386,39,40,420,421,423,43,45,46,47,48,49";
const PREISLISTE = `ISO,Country,Origination Prefixes,Destination Prefixes,Description,Interval 1,Interval N,Rate,Price Per Call,Exact Match
IT,Italy,,39,Italy,60,60,0.0101,,NO
IT,Italy,"${EWR}",39,Italy - From EEA,60,60,0.0061,,NO
IT,Italy,,39333,Italy - Mobile TIM,60,60,0.2501,,NO
IT,Italy,"${EWR}",39333,Italy - Mobile TIM - From EEA,60,60,0.0301,,NO
DE,Germany,,49,Germany,60,60,0.0231,,NO
DE,Germany,"${EWR}",49,Germany - From EEA,60,60,0.0081,,NO
DE,Germany,local,493,Germany - Fixed - Local,60,60,0.0100,,NO
DE,Germany,,491511,Germany - Mobile T-Mobile,60,60,0.0401,,NO
DE,Germany,"${EWR}",491511,Germany - Mobile T-Mobile - From EEA,60,60,0.0201,,NO
US,United States,,1,United States 48 (Zone 1),60,60,0.0050,,NO
US,United States,,1415,United States 48 (Zone 1),60,60,0.0050,,NO
CA,Canada,,1604,Canada (Zone 1),60,60,0.0050,,NO
CA,Canada,,1XXX311,Canada - N11,60,60,0.7500,,NO
`;

export const zeigeTarife = (antwort, adresse) =>
  antworteJson(antwort, HTTP_OK, { data: { global_conversational: { tariff_link: `${adresse}${PREISLISTE_PFAD}` } } });

export function zeigePreisliste(antwort) {
  antwort.writeHead(HTTP_OK, { "content-type": "text/csv" });
  antwort.end(PREISLISTE);
}
