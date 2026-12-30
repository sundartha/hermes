import { ERSATZ_ZUGANG_TESTWERT, RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE } from "./bestand-adressen.js";

export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const ERSATZ = "https://ersatz-last.example.invalid";
export const METRIK_ADRESSE = "https://metriken.example.invalid";
export const RENDER_LOKAL = "http://127.0.0.1:9";

export const ZUGAENGE = Object.freeze({
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  STAGING_METRIK_URL: METRIK_ADRESSE,
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
  RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL,
  GITHUB_SHA: COMMIT,
});
export const UMGEBUNG = Object.freeze({ ...ZUGAENGE, RENDER_API_URL: RENDER_LOKAL });

export const messwertAntwort = (wert = 0) => Response.json({ status: "success", data: { resultType: "vector", result: [{ metric: {}, value: [0, String(wert)] }] } });
