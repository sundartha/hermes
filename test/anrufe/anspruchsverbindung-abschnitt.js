const ANSPRUCH_ANWEISUNG = "UPDATE call SET el_nachlauf_started_at";
const ZURUECK = "ROLLBACK";
const ABSCHLUSS = "COMMIT";
const FRISTEN_ABFRAGE = "WITH kandidaten AS";
const TAKT_SCHREIBZIEL = "INSERT INTO anruf_frist";
const TAKT_KONTEXT = "SELECT set_config('app.current_tenant'";
const ZEITGRENZE_ANWEISUNG = "SELECT set_config('statement_timeout'";
const TAKT_MERKMALE = [FRISTEN_ABFRAGE, TAKT_SCHREIBZIEL];
const ANSPRUCH_MERKMALE = [ANSPRUCH_ANWEISUNG, ZURUECK];
const TRANSAKTIONSENDE = [ABSCHLUSS, ZURUECK];
const NICHT_GEFUNDEN = -1;
const EINS = 1;

const anweisungenSeit = (mitschnitt, nr, vorher) => mitschnitt.verbindungen()[nr].slice(vorher[nr]);
const endetTransaktion = (anweisungen) => anweisungen.some((text) => TRANSAKTIONSENDE.includes(text.trim().toUpperCase()));

export function anweisungenBisZurueck(mitschnitt, nr, vorher) {
  const seit = anweisungenSeit(mitschnitt, nr, vorher);
  const ende = seit.findIndex((text) => text.includes(ZURUECK));
  return ende === NICHT_GEFUNDEN ? seit : seit.slice(0, ende + EINS);
}

function standDerVerbindungen(mitschnitt, { vorher, nummern }) {
  const geschlossen = mitschnitt.geschlossen();
  return nummern.map((nr) => ({ nr, geschlossen: geschlossen[nr], seitMesspunkt: anweisungenSeit(mitschnitt, nr, vorher) }));
}

function geschlossenOhneTransaktionsende(mitschnitt, { vorher, nummern }) {
  const ohneEnde = standDerVerbindungen(mitschnitt, { vorher, nummern }).filter(
    ({ geschlossen, seitMesspunkt }) => geschlossen && !endetTransaktion(seitMesspunkt),
  );
  if (ohneEnde.length === 0) return;
  throw new Error(`gehaltene Verbindung ohne COMMIT oder ROLLBACK seit dem Messpunkt geschlossen: ${JSON.stringify(ohneEnde)}`);
}

async function warteMitStandBeimAbbruch(t, mitschnitt, { schritt, vorher, nummern, bedingung }) {
  const beimAbbruch = () => t.diagnostic(`${schritt} wartet auf gehaltene Verbindungen: ${JSON.stringify(standDerVerbindungen(mitschnitt, { vorher, nummern }))}`);
  t.signal.addEventListener("abort", beimAbbruch, { once: true });
  try {
    return await mitschnitt.warteBis(t, bedingung);
  } finally {
    t.signal.removeEventListener("abort", beimAbbruch);
  }
}

export async function anspruchsabschnitteErkannt(t, mitschnitt, { vorher, gehalten }) {
  const enthaelt = (nr, merkmale) => anweisungenBisZurueck(mitschnitt, nr, vorher).some((text) => merkmale.some((merkmal) => text.includes(merkmal)));
  const istKontextOhneZeitgrenze = (nr) => enthaelt(nr, [TAKT_KONTEXT]) && !enthaelt(nr, [ZEITGRENZE_ANWEISUNG]);
  const istTakt = (nr) => enthaelt(nr, TAKT_MERKMALE) || istKontextOhneZeitgrenze(nr);
  const istFremd = (nr) => !istTakt(nr) && enthaelt(nr, [ZEITGRENZE_ANWEISUNG]) && !enthaelt(nr, [ANSPRUCH_ANWEISUNG]);
  const istAnspruch = (nr) => !istTakt(nr) && !istFremd(nr) && enthaelt(nr, ANSPRUCH_MERKMALE);
  const eingeordnet = (nr) => endetTransaktion(anweisungenSeit(mitschnitt, nr, vorher)) || istTakt(nr) || istFremd(nr) || istAnspruch(nr);
  await warteMitStandBeimAbbruch(t, mitschnitt, {
    schritt: "Einordnen",
    vorher,
    nummern: gehalten,
    bedingung: () => {
      geschlossenOhneTransaktionsende(mitschnitt, { vorher, nummern: gehalten });
      return gehalten.every(eingeordnet);
    },
  });
  return gehalten.filter(istAnspruch);
}

export function transaktionenBeendet(t, mitschnitt, { vorher, nummern }) {
  return warteMitStandBeimAbbruch(t, mitschnitt, {
    schritt: "ROLLBACK",
    vorher,
    nummern,
    bedingung: () => {
      geschlossenOhneTransaktionsende(mitschnitt, { vorher, nummern });
      return nummern.every((nr) => endetTransaktion(anweisungenSeit(mitschnitt, nr, vorher)));
    },
  });
}
