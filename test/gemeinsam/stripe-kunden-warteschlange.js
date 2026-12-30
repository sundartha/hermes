const STRIPE_KUNDE = "stripe_kunde";
const GLEICHZEITIG = 5;

const WARTET_AUF_ERSTEN_VERSUCH_SQL = `SELECT count(*)::int AS anzahl FROM stripe_kunde_abgleich
  WHERE kunde = $1 AND gemeldet_am IS NOT NULL AND (gelesen_am IS NULL OR gelesen_am < gemeldet_am) AND naechster_versuch_am IS NULL`;

export function stripeKundenWarteschlange(makeMemoryQueue) {
  const warteschlange = makeMemoryQueue();
  let nimmtAn = true;
  return {
    setzeAnnahme(annahme) {
      nimmtAn = annahme;
    },
    reiheStripeKundeEin: async (kunde) => {
      if (!nimmtAn) throw new Error("Testaufbau: die Warteschlange nimmt nichts an");
      return warteschlange.enqueue({ kind: STRIPE_KUNDE, payload: { kunde }, idempotencyKey: `${STRIPE_KUNDE}_${kunde}` });
    },
    arbeiteAb: (verarbeite) => warteschlange.drain(({ payload }) => verarbeite(payload.kunde), STRIPE_KUNDE, { gleichzeitig: GLEICHZEITIG }),
  };
}

export async function stripeKundenWarteschlangeFuer(wireWebLogin) {
  const { makeMemoryQueue } = await import("../../src/nummern/eingang.ts");
  const { reiheStripeKundeEin, arbeiteAb } = stripeKundenWarteschlange(makeMemoryQueue);
  return async (angaben) => {
    const hermes = await wireWebLogin({ ...angaben, reiheStripeKundeEin });
    return { ...hermes, arbeiteStripeKundenAb: () => arbeiteAb(hermes.verarbeiteStripeKunde) };
  };
}

export async function stripeKundeVerarbeitet(sql, kunde) {
  const antwort = await sql(WARTET_AUF_ERSTEN_VERSUCH_SQL, [kunde]);
  const [{ anzahl }] = antwort.rows ?? antwort;
  return anzahl === 0;
}
