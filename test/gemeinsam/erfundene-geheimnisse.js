export const WEBSOCKET_BEISPIEL_SCHLUESSEL = "dGhlIHNhbXBsZSBub25jZQ==";

export const WEB_SITZUNGS_GEHEIMNIS = "test-secret-012345678901234567890";

export const SMOKE_SITZUNGS_GEHEIMNIS = "bk5-smoke-secret-0123456789";
export const SMOKE_WEBHOOK_GEHEIMNIS = "whsec_bk5_smoke";

export const STRIPE_SIGNATUR_GEHEIMNIS = "whsec_5f2a9c81d7e64b03a1c8e9f27d6b4a50";
export const STRIPE_ROUTEN_GEHEIMNIS = "whsec_8c1e47b2a90d36f5e2b7c4a19d03f6e8";
export const STRIPE_FALSCHES_GEHEIMNIS = "whsec_e03b6d9f14a27c85b9e2d60f3a7c4b18";
export const STRIPE_GRUNDUMGEBUNG_SCHLUESSEL = "sk_test_grundumgebung";
export const STRIPE_GRUNDUMGEBUNG_GEHEIMNIS = "whsec_grundumgebung";
export const STRIPE_REGISTER_SCHLUESSEL = "sk_test_register";
export const STRIPE_RESERVIERUNG_SCHLUESSEL = "sk_test_reservierung";
export const STRIPE_LESEN_SCHLUESSEL = "sk_test_lesen";
export const TELNYX_RESERVIERUNG_SCHLUESSEL = "KEYtest-reservierung";
export const TELNYX_MESSZEILE_SCHLUESSEL = "KEYtest-secret";
export const TELNYX_GAP10_SCHLUESSEL = "KEYtest-gap10-schluessel";
export const TELNYX_ABBRUCH_SCHLUESSEL = "KEYtest-abbruch-zwei-instanzen";
export const TELNYX_FEHLERSERIE_SCHLUESSEL = "KEYtest-fehlerserie-eingehend";
export const STRIPE_ALARM_GEHEIMNIS = "whsec_2d7f90c3e5a18b46f0c2d9e7a3b51f64";

export const ANTHROPIC_SCHLUESSEL_BEISPIEL = "test-eroeffnung-3735-key";
export const AUSFALLPROBE_SCHLUESSEL = "ausfallprobe-erfunden-nicht-echt";

export const PASSWORT_BEISPIEL = "Hunter2secret!";

const TOKEN_RUMPF = "Ab3_x-9Q";

export const LANGE_TOKEN = {
  skProj: `sk-proj-${TOKEN_RUMPF.repeat(20)}`,
  skAnt: `sk-ant-api03-${TOKEN_RUMPF.repeat(12)}AA`,
  longJwt: `eyJhbGciOiJSUzI1NiJ9.eyJ${"a".repeat(700)}.${"b".repeat(342)}`,
  githubPat: `github_pat_11ABCDEFG0123456789abc_${"x".repeat(59)}`,
};

export const PEM_RSA_ANFANG = "-----BEGIN RSA PRIVATE KEY-----";
export const PEM_RSA_ENDE = "-----END RSA PRIVATE KEY-----";
export const PGP_ANFANG = "-----BEGIN PGP PRIVATE KEY BLOCK-----";
export const PGP_ENDE = "-----END PGP PRIVATE KEY BLOCK-----";

export const TOKEN_FORMEN = [
  "AKIA1234567890ABCDEF",
  "ghp_a1B2c3D4e5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
  "sk_live_a1B2c3D4e5F6g7H8i9J0",
  "AIzaa1B2c3D4e5F6g7H8i9J0k1L2m3N4o5Pq6r7",
  "sk-a1B2c3D4e5F6g7H8i9J0k1L2",
  "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ0ZXN0LXQyLTE1In0.c2lnbmF0dXJlLXRlc3Q",
  "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQEFAASCAT8w\n-----END PRIVATE KEY-----",
];

export const LLM_LUECKEN_SCHLUESSEL = "sk-3395-nur-im-header";

export const AUSFALLPROBE_MARKER = "ausfallprobe-marker-aufrufer-nicht-echt";

export const STRIPE_ABO_MESSUNG_SCHLUESSEL = "sk_test_messung_abo";
export const STRIPE_ABO_MESSUNG_GEHEIMNIS = "whsec_messung";
export const BREVO_ABO_MESSUNG_SCHLUESSEL = "brevo-messung";
export const OTLP_MESSWERTE_TOKEN = "t".repeat(20);
export const STRIPE_MAIL_ZAHLUNG_MESSUNG_SCHLUESSEL = "sk_test_messung_mail_zahlung";
export const TELNYX_TRUNK_SCHLUESSEL = "KEYtest-trunk-schluessel";
export const ELEVENLABS_FEHLERSTATUS_SCHLUESSEL = "xi_fehlerstatus_key";
export const SIP_FEHLERSTATUS_PASSWORT = "fehlerstatus-passwort-".padEnd(40, "x");
export const INIT_WEBHOOK_FEHLERSTATUS_TOKEN = "t".repeat(40);
export const TELNYX_PG_EIGENE_NUMMER_SCHLUESSEL = "KEYtest-pg-eigene-nummer-schluessel";
export const TELNYX_EIGENE_NUMMER_SCHLUESSEL = "KEYtest-eigene-nummer-schluessel";
export const TELNYX_NANP_SCHLUESSEL = "KEYtest-nanp-schluessel";
export const TELNYX_IRSF_SCHLUESSEL = "KEYtest-irsf-schluessel";
export const TELNYX_CAP_SCHLUESSEL = "KEYtest-cap-schluessel";
export const TELNYX_SU_SCHLUESSEL = "KEYtest-su-schluessel";
export const EXA_SCHLUESSEL_BEISPIEL = "recherche-verhalten-exa-key";

export const NACHKONTROLLE_LAUF_TOKEN = "lauf-token-erfunden-nachkontrolle";
export const NACHKONTROLLE_UPDATE_TOKEN = "update-token-erfunden-nachkontrolle";
export const LASTLAUF_WERKZEUG_TOKEN = "lastlauf-erfundenes-werkzeug-token-0123456789";

export const KENNZAHLEN_PASSWORT = "Kz-erfunden-Passwort-0001";
export const KENNZAHLEN_PASSWORT_SONDERZEICHEN = "a@b%c";
export const KENNZAHLEN_PASSWORT_SONDERZEICHEN_KODIERT = "a%40b%25c";
export const KENNZAHLEN_PASSWORT_NICHT_DEKODIERBAR = "Kz%zz-roh-0002";
export const DEEPSEEK_SCHLUESSEL_BEISPIEL = "test-deepseek-wachen-key";
export const EL_R5_SCHLUESSEL = "el-r5-geheim";
export const KENNZAHLEN_PASSWORT_ABFRAGE = "Kz-erfunden-Abfrage-0003";
export const KENNZAHLEN_PASSWORT_LEERER_HOST = "Kz-erfunden-Socket-0004";
export const KENNZAHLEN_PASSWORT_UNZERLEGBAR = "Kz-erfunden-Unzerlegbar-0005";
export const KENNZAHLEN_PASSWORT_ABFRAGE_KODIERT = "Kz%2Derfunden-Abfrage-0003";
export const KENNZAHLEN_PASSWORT_UNZERLEGBAR_KODIERT = "Kz%2Derfunden-Dekodiert-0006";
export const KENNZAHLEN_PASSWORT_UNZERLEGBAR_DEKODIERT = "Kz-erfunden-Dekodiert-0006";
export const KENNZAHLEN_PASSWORT_OHNE_SCHEMA = "Kz-erfunden-Passwort-0007";

export const EL_OUTBOUND_SCHLUESSEL_BEISPIEL = "el-outbound-erfunden-key";
export const EL_OUTBOUND_AGENT_ID_BEISPIEL = "agent_el_outbound_erfunden";
export const PLATFORM_ALERT_SMS_TO_BEISPIEL = "+4915100000000";

export const PROBE_TELNYX_SCHLUESSEL = "KEYtest-probe-schluessel-erfunden";

export const EL_REGISTRIERUNG_BOOT_SCHLUESSEL = "el-registrierung-boot-erfunden";
export const PROBE_STAGING_TEST_TOKEN = "stgtest-probe-token-erfunden";

export const SIP_PASSWORT_BEISPIEL = "sip-pw-erfunden-nicht-echt";

export const H7C2B4B2_UNBEKANNTER_BINDUNGS_TOKEN = "h7c2b4b2-token-den-niemand-hat";

export const H7C2B4B2_FEHLER_NACH_DEM_SENDEN = "h7c2b4b2-nach-dem-senden";

export const H7C2B4B2_WERKZEUG_TOKEN = "h7c2b4b2-werkzeug-token-testgeheim";
export const H7C2B4B2_TOKEN_EINES_ANDEREN_MANDANTEN = "h7c2b4b2-mandanten-token-eines-anderen";
export const H7C2B4B2_BINDUNGS_TOKEN = "h7c2b4b2-bindungs-token-nur-fuer-den-test";
export const H7C2B4B2_FREMDER_BINDUNGS_TOKEN = "h7c2b4b2-bindungs-token-eines-anderen-anrufs";
export const H7C2B4B2_ERFUNDENES_TOKEN = "h7c2b4b2-erfundenes-token";
export const H7C2B4B4_DEPLOY_TOKEN = "h7c2b4b4-deploy-token-testgeheim-mindestens-32-zeichen";

export const RESTRICTED_TOKEN_ZWISCHEN = "AKIAABCDEFGHIJKLMNOP";
export const RESTRICTED_TOKEN_NACH_KENNUNG = "AKIAQRSTUVWXYZ012345";
export const RESTRICTED_PEM_BLOCK = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";
export const RESTRICTED_TOKEN_IN_KARTE = "sk-4111111111111111abcd";
export const RESTRICTED_TOKEN_MIT_KENNWORT = "sk_live_abcdefghijklmnop1234";
export const RESTRICTED_TOKEN_MIT_ANHANG = "AKIAABCDEFGHIJKLMNOPQRS";
export const ELEVENLABS_TOOL_TOKEN_ERSTE_RUECKFRAGE = "el-tool-token-erste-rueckfrage";
export const ELEVENLABS_TOOL_TOKEN_TEST_UHR = "el-tool-token-test-uhr-testgeheim";
export const TELNYX_KAUF_ECHT_SCHLUESSEL = "KEYtest-kauf-echt-schluessel";
export const OIDC_KAUF_ECHT_GEHEIMNIS = "kauf-echt-oidc-geheimnis-erfunden";
export const WORKOS_VERWALTUNG_SCHLUESSEL = "workos-verwaltung-erfunden";
export const EL_LISTE_SCHLUESSEL = "xi_liste_key";
export const VORSPANN_RUECKFALL_SCHLUESSEL = "vorspann-rueckfall-erfunden";
export const VORSPANN_RUECKFALL_TELNYX_SCHLUESSEL = "KEYtest-vorspann-rueckfall-erfunden";

export const PROBE_ZUGANG_SCHLUESSEL = "probe-zugang-erfunden-".padEnd(48, "p");
export const PROBE_ZUGANG_SCHLUESSEL_ABWEICHEND = "probe-zugang-erfunden-".padEnd(47, "p") + "q";
export const PROBE_ZUGANG_SCHLUESSEL_ZU_KURZ = "probe-zugang-kurz".padEnd(31, "k");

export const PROBE_WERKZEUGFEHLER_SCHLUESSEL = "sk_AbCdEf12GhIjKl34MnOp";
export const PROBE_WERKZEUGFEHLER_TELEFON = "+4917312345678";
export const PROBE_WERKZEUGFEHLER_EMAIL = "max.mustermann@firma.de";

export const SCHLUESSELBUND_ELEVENLABS_SCHLUESSEL = "sk_schluesselbund_erfunden_0001";
export const KEINE_SPRACHE_SITZUNGS_GEHEIMNIS = "keine-sprache-sitzung-erfunden-01";

export const VERGLEICH_LINKS_STATUS_TOKEN = "vergleich-links-status-".padEnd(40, "l");
export const VERGLEICH_RECHTS_STATUS_TOKEN = "vergleich-rechts-status-".padEnd(40, "r");
export const VERGLEICH_ELEVENLABS_SCHLUESSEL = "sk_vergleich_erfunden_0001";
export const VERGLEICH_WERKZEUG_KOPFWERT = "vergleich-werkzeug-kopf-erfunden-01";
export const KLINGEL_WERKZEUG_TOKEN = "klingel-erfundenes-werkzeug-token-7658";
export const DEPLOY_WEG_GITHUB_TOKEN = "ghs_erfunden_deploy_weg_nicht_echt";

export const STRIPE_START_TEST_SCHLUESSEL = "sk_test_erfunden_startpruefung";
export const STRIPE_START_TEST_SCHLUESSEL_EINGESCHRAENKT = "rk_test_erfunden_startpruefung";
export const STRIPE_START_LIVE_SCHLUESSEL = "sk_live_erfunden_startpruefung";
export const STRIPE_START_LIVE_SCHLUESSEL_EINGESCHRAENKT = "rk_live_erfunden_startpruefung";
export const STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH = "pk_test_erfunden_startpruefung";
export const STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH = "pk_live_erfunden_startpruefung";
export const STRIPE_START_SCHLUESSEL_OHNE_MODUS = "pk_erfunden_startpruefung";
export const STRIPE_START_SCHLUESSEL_OHNE_ART = "erfunden_startpruefung";

export const STRIPE_NUR_US_SCHLUESSEL = "sk_test_nur_us";
export const STRIPE_ABGLEICH_SCHLUESSEL = "sk_test_abgleich";
export const STRIPE_SPERRE_ABO_SCHLUESSEL = "sk_test_sperre_abo";
export const STRIPE_KENNZAHLEN_SCHLUESSEL = "sk_test_kennzahlen";
export const STRIPE_TAUSCH_WEGE_SCHLUESSEL = "sk_test_tausch_wege";
export const ELEVENLABS_ABGLEICH_SCHLUESSEL = "el-abgleich-erfunden-nicht-echt";
export const ERSATZ_STRIPE_TESTGEHEIMNIS = "whsec_ersatz_7b3d91e04c2a58f6d1e9b0a4c7f2e365";
export const ERSATZ_ZUGANG_TESTWERT = "ersatz_zugang_4e8a1c7f02b9d365a1f0c8e7b2d49a63";
export const ERSATZ_ZUGANG_FALSCH = "ersatz_zugang_falsch_9c2e5a0b7d14f863";
export const ERSATZ_WERKZEUG_TOKEN = "ersatz_werkzeug_token_5d1f8b3e0a7c4296";
export const ERSATZ_MANDANTEN_TOKEN = "ersatz_mandanten_token_a63e9f20c7b14d58";
export const ERSATZ_SIP_PASSWORT = "ersatz_sip_passwort_3f7c0a9e2b6d1584";
export const ERSATZ_OIDC_CLIENT_GEHEIMNIS = "ersatz_oidc_client_geheimnis_8e2a6c41f0b9d357";

export const RENDER_SCHLUESSEL_BEISPIEL = "rnd_erfunden_beispiel_nicht_echt";

export const SLACK_WEBHOOK_GEHEIMER_TEIL = "slackgeheimnisErfunden4711q7x9";
export const SLACK_WEBHOOK_PFAD = `T0ERFUNDEN/B0ERFUNDEN/${SLACK_WEBHOOK_GEHEIMER_TEIL}`;
export const SLACK_WEBHOOK_ADRESSE = `https://hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`;

export const SCHLUESSELSUCHE_WERKZEUG_TOKEN = "schluesselsuche-werkzeug-token-testgeheim";
export const SCHLUESSELSUCHE_FREMDES_BINDUNGS_TOKEN = "schluesselsuche-bindungs-token-das-keiner-hat";

export const ELEVENLABS_PUSH_SCHLUESSEL = "sk_push_cli_erfunden_0001";

export const TELNYX_AUFLEGEN_SCHLUESSEL = "KEYtest-auflegen-wiederholt";
export const ELEVENLABS_AUFLEGEN_SCHLUESSEL = "sk_auflegen_wiederholt_erfunden_0001";
export const STRIPE_FREIGABE_ENDUNG = "_secret_erfundene_freigabe";
