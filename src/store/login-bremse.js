import { createHmac, hkdfSync } from "node:crypto";
import { loescheWecker, stelleWecker } from "../utils/eingang.ts";

const HKDF_INFO_LOGIN_BREMSE = Buffer.from("hermes-login-bremse-v1", "utf8");
const HKDF_KEY_LENGTH = 32;

const MAX_GLEICHZEITIG = 4;
const ZAEHLDAUER_ANNAHME_MS = 25;
const ZAEHL_FRIST_MS = 3000;
const MAX_WARTEND = (MAX_GLEICHZEITIG * ZAEHL_FRIST_MS) / ZAEHLDAUER_ANNAHME_MS;

const ZAEHLEN_SQL = `
  INSERT INTO login_bremse AS b (schluessel, anzahl, beginn_ms, fenster_ms)
  VALUES ($1, 1, $2, $3)
  ON CONFLICT (schluessel) DO UPDATE SET
    anzahl = CASE WHEN b.beginn_ms + $3 <= $2 THEN 1 ELSE b.anzahl + 1 END,
    beginn_ms = CASE WHEN b.beginn_ms + $3 <= $2 THEN $2 ELSE b.beginn_ms END,
    fenster_ms = $3
  RETURNING anzahl, beginn_ms`;

const ABGELAUFENE_ENTFERNEN_SQL = `DELETE FROM login_bremse WHERE fenster_ms = $1 AND beginn_ms <= $2`;

function deriveLoginBremseKey(sessionSecret) {
  return Buffer.from(
    hkdfSync("sha256", sessionSecret, Buffer.alloc(0), HKDF_INFO_LOGIN_BREMSE, HKDF_KEY_LENGTH),
  );
}

export function makeLoginBremse(runner, sessionSecret) {
  const key = deriveLoginBremseKey(sessionSecret);
  const verschluesselt = (schluessel) => createHmac("sha256", key).update(schluessel).digest("hex");

  const zaehleInDatenbank = async ({ schluessel, nowMs, windowMs }) => {
    const { rows } = await runner.withClient(async (client) => {
      await client.query(ABGELAUFENE_ENTFERNEN_SQL, [windowMs, nowMs - windowMs]);
      return client.query(ZAEHLEN_SQL, [verschluesselt(schluessel), nowMs, windowMs]);
    });
    return { anzahl: Number(rows[0].anzahl), beginnMs: Number(rows[0].beginn_ms) };
  };

  const warteschlange = new Set();
  let laufend = 0;

  const naechste = () => {
    const [eintrag] = warteschlange;
    if (!eintrag) return;
    warteschlange.delete(eintrag);
    starte(eintrag);
  };

  const starte = ({ anfrage, resolve, reject }) => {
    laufend += 1;
    zaehleInDatenbank(anfrage)
      .then(resolve, reject)
      .finally(() => {
        laufend -= 1;
        naechste();
      });
  };

  return {
    zaehlen(anfrage) {
      return new Promise((resolve, reject) => {
        if (warteschlange.size >= MAX_WARTEND) {
          return reject(new Error("login-bremse: Warteschlange voll"));
        }
        const eintrag = { anfrage, resolve, reject };
        const frist = stelleWecker(() => {
          warteschlange.delete(eintrag);
          reject(new Error("login-bremse: Zaehlen ueberschreitet die Frist"));
        }, ZAEHL_FRIST_MS);
        const aufraeumen = () => loescheWecker(frist);
        eintrag.resolve = (wert) => (aufraeumen(), resolve(wert));
        eintrag.reject = (fehler) => (aufraeumen(), reject(fehler));
        if (laufend < MAX_GLEICHZEITIG) starte(eintrag);
        else warteschlange.add(eintrag);
      });
    },
  };
}
