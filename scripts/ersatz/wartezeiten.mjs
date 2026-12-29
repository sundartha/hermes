const PRODUKTION = "Produktion 20. bis 25.12.2026, 12 Anrufe";
const ANNAHME = "Annahme, nicht gemessen";

export const WARTEZEITEN = Object.freeze({
  telnyx: {
    standard: { medianMs: 150, p95Ms: 400, quelle: ANNAHME },
    wege: [{ methode: "POST", vorlage: "/v2/calls", medianMs: 535, p95Ms: 1030, quelle: `${PRODUKTION}: Durchschnitt 0,58 s` }],
  },
  elevenlabs: {
    standard: { medianMs: 200, p95Ms: 500, quelle: ANNAHME },
    wege: [
      {
        methode: "POST",
        vorlage: "/v1/text-to-speech/{voice_id}/stream",
        medianMs: 1370,
        p95Ms: 2650,
        quelle: `${PRODUKTION}: Durchschnitt 1,48 s bis zum vollständigen Ton; die Zeit bis zum ersten Tonstück ist nicht gemessen`,
      },
      { methode: "GET", vorlage: "/v1/convai/phone-numbers/{phone_number_id}", medianMs: 200, p95Ms: 500, quelle: ANNAHME },
      { methode: "POST", vorlage: "/v1/convai/sip-trunk/outbound-call", medianMs: 200, p95Ms: 500, quelle: ANNAHME },
    ],
  },
  anthropic: {
    standard: { medianMs: 1500, p95Ms: 4000, quelle: ANNAHME },
    wege: [{ methode: "POST", vorlage: "/v1/messages", medianMs: 1500, p95Ms: 4000, quelle: ANNAHME }],
  },
  workos: {
    standard: { medianMs: 200, p95Ms: 500, quelle: ANNAHME },
    wege: [{ methode: "POST", vorlage: "/user_management/authenticate", medianMs: 200, p95Ms: 500, quelle: ANNAHME }],
  },
  stripe: { standard: { medianMs: 300, p95Ms: 800, quelle: ANNAHME }, wege: [] },
  exa: { standard: { medianMs: 1000, p95Ms: 2500, quelle: ANNAHME }, wege: [] },
  brevo: { standard: { medianMs: 200, p95Ms: 500, quelle: ANNAHME }, wege: [] },
});
