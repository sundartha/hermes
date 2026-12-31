import { startServer } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const LOG_VORSILBE = "[lebenszeichen]";

export const MELDE_TOKEN = "erfundenes-lebenszeichen-token";
export const MELDE_PFAD = `/api/v1/heartbeat/${MELDE_TOKEN}`;

export const antwortetMit = (status) => (antwort) => {
  antwort.writeHead(status);
  antwort.end();
};

export function quellenVon(dienst, ...weitere) {
  return { quellen: [dienst.ereignisse, ...weitere], kind: dienst.child, ausgabe: () => dienst.stdout };
}

export async function wirdWahr(t, quellen, bedingung) {
  await warteBis(t, quellen, bedingung);
  return true;
}

export function lebenszeichenZeilen(dienst) {
  return dienst.stdout.split("\n").filter((zeile) => zeile.includes(LOG_VORSILBE));
}

async function mitLebenszeichenDienst(umgebung, pruefung) {
  const dienst = await startServer({ env: umgebung });
  try {
    await pruefung(dienst);
  } finally {
    await dienst.stop();
  }
}

function meldeZiel(attrappenUrl) {
  const adresse = `${attrappenUrl}${MELDE_PFAD}`;
  return { adresse, adressTeile: [adresse, new URL(attrappenUrl).host, MELDE_TOKEN] };
}

async function mitEmpfaenger(antworte, pruefung) {
  const attrappe = await starteAnbieterServer(({ req, res, vermerke }) => {
    vermerke({ pfad: req.url });
    antworte(res);
  });
  try {
    await pruefung({ ...meldeZiel(attrappe.url), meldungen: attrappe.anfragen, ereignisse: attrappe.ereignisse });
  } finally {
    await attrappe.close();
  }
}

export async function mitGemeldetemDienst({ antworte, umgebung }, pruefung) {
  await mitEmpfaenger(antworte, (empfaenger) =>
    mitLebenszeichenDienst({ HERZSCHLAG_URL: empfaenger.adresse, ...umgebung }, (dienst) =>
      pruefung(dienst, empfaenger),
    ),
  );
}

export async function mitLebenszeichenDienstAufPostgres(umgebung, pruefung) {
  const dienst = await starteHermesAufEchtemPostgres(umgebung.DATABASE_URL, umgebung);
  try {
    await pruefung(dienst);
  } finally {
    await dienst.stop();
  }
}

export async function mitGemeldetemDienstAufPostgres({ antworte, umgebung }, pruefung) {
  await mitEmpfaenger(antworte, (empfaenger) =>
    mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: empfaenger.adresse, ...umgebung }, (dienst) =>
      pruefung(dienst, empfaenger),
    ),
  );
}
