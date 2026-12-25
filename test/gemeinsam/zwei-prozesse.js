import { abrufMitFrist } from "./antwortfrist.mjs";
import { pgStartUmgebung } from "./pg-start-umgebung.js";

const DEPLOY_TOKEN = "s1-zwei-prozesse-deploy-token-mindestens-32";

export function gemeinsameUmgebung(adresse, env) {
  return pgStartUmgebung(adresse, { HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN, ...env });
}

export function anfrage(prozess, pfad, { methode = "GET", koerper, kopfzeilen = {} } = {}) {
  const zusaetzlicheKopfzeilen = Object.fromEntries(
    Object.entries(kopfzeilen).filter(([name]) => name.toLowerCase() !== "authorization"),
  );
  return abrufMitFrist(`${prozess.localUrl}${pfad}`, {
    method: methode,
    headers: {
      ...zusaetzlicheKopfzeilen,
      Authorization: `Bearer ${DEPLOY_TOKEN}`,
      ...(koerper === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(koerper === undefined ? {} : { body: JSON.stringify(koerper) }),
  });
}
