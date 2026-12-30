import { test } from "node:test";

import { aufbau, genauEinKonto, KUNDE } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { warteBis } from "../pg-helpers.js";

test("Alle Server enden, nachdem die Meldung zu einem Kauf vermerkt ist und bevor einer sie verarbeitet: Der nächste Server, der startet, legt das Konto genau einmal an, ohne neue Meldung", { timeout: 120_000 }, async (t) => {
  const welt = await aufbau(t, { QUEUE_BACKEND: "pgboss" });
  if (!welt) return;
  const { a, b, sql, aenderungen, weitererServer } = welt;
  await Promise.all([a.stop(), b.stop()]);
  await sql("INSERT INTO stripe_kunde_abgleich (kunde, gemeldet_am) VALUES ($1, clock_timestamp())", [KUNDE]);

  const neuer = await weitererServer();

  await warteBis(t, { quellen: [aenderungen], kind: neuer.child, ausgabe: () => neuer.stdout }, async () => {
    const [mandant] = await sql("SELECT status FROM tenant WHERE stripe_customer_id = $1", [KUNDE]);
    return mandant?.status === "active";
  });
  await genauEinKonto({ ...welt, a: neuer });
});
