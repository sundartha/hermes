import { AsyncLocalStorage } from "node:async_hooks";
import { stelleTakt } from "./zeitquelle.ts";

interface Arbeitsgang {
  folgearbeit: Set<Promise<void>>;
  ersterFehler: { fehler: unknown } | null;
}

const kontext = new AsyncLocalStorage<Arbeitsgang>();
const laufJeName = new Map<string, () => void>();
const laufendeTaktlaeufe = new Set<Promise<unknown>>();
let takteAngehalten = false;

const neuerArbeitsgang = (): Arbeitsgang => ({ folgearbeit: new Set(), ersterFehler: null });

async function folgearbeitAbwarten({ folgearbeit }: Arbeitsgang): Promise<void> {
  while (folgearbeit.size > 0) await Promise.all(folgearbeit);
}

export function imHintergrund(arbeit: () => unknown, beiFehler: (fehler: unknown) => void): void {
  const ausloeser = kontext.getStore();
  const gang = neuerArbeitsgang();
  const ergebnis = kontext.run(
    gang,
    () =>
      new Promise((fertig) => {
        fertig(arbeit());
      }),
  );
  void ergebnis.catch(beiFehler);
  const ende = ergebnis
    .catch((fehler: unknown) => {
      gang.ersterFehler ??= { fehler };
    })
    .then(() => folgearbeitAbwarten(gang))
    .then(() => {
      if (!ausloeser) return;
      ausloeser.ersterFehler ??= gang.ersterFehler;
      ausloeser.folgearbeit.delete(ende);
    });
  ausloeser?.folgearbeit.add(ende);
}

function laufeBisZumEnde(rueckruf: () => void): Promise<Arbeitsgang> {
  const gang = neuerArbeitsgang();
  kontext.run(gang, rueckruf);
  return folgearbeitAbwarten(gang).then(() => gang);
}

export function stelleLauftakt(name: string, rueckruf: () => void, ms: number): NodeJS.Timeout {
  laufJeName.set(name, rueckruf);
  return stelleTakt(() => {
    if (takteAngehalten) return;
    const ende = laufeBisZumEnde(rueckruf).finally(() => laufendeTaktlaeufe.delete(ende));
    laufendeTaktlaeufe.add(ende);
  }, ms);
}

export async function starteGeplantenLauf(name: string): Promise<void> {
  const rueckruf = laufJeName.get(name);
  if (!rueckruf) throw new Error(`Kein geplanter Lauf heißt „${name}“. Bekannt sind: ${[...laufJeName.keys()].join(", ")}`);
  const { ersterFehler } = await laufeBisZumEnde(rueckruf);
  if (ersterFehler) throw ersterFehler.fehler;
}

export async function halteLauftakteAn(): Promise<void> {
  takteAngehalten = true;
  await Promise.all(laufendeTaktlaeufe);
}
