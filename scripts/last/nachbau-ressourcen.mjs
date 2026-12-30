import { bisZum, fasseAblesungenZusammen, istZahl, nichtGemessen } from "./messwert.mjs";
import { sammleDatenbank } from "./ressourcen-datenbank.mjs";
import { gueltigkeit, KEIN_VOLLER_TAKT, messeImTakt, sammleErsatz, sammleLasttreiber, ungueltigWegen, vereine } from "./ressourcen.mjs";

const PROZENT = 100;
const NICHT_LESBAR = "container_nicht_lesbar";

async function leseContainer({ lies }) {
  const um = Date.now();
  try {
    return { um, ...(await lies()) };
  } catch {
    return { um };
  }
}

function anteile({ cpu, speicherMb }, ablesungen) {
  return ablesungen.slice(1).map((ablesung, stelle) => {
    const vorige = ablesungen[stelle];
    return {
      cpu: ((ablesung.cpuMs - vorige.cpuMs) * PROZENT) / ((ablesung.um - vorige.um) * cpu),
      speicher: (ablesung.speicherMb * PROZENT) / speicherMb,
    };
  });
}

function ueberAlle(jeContainer, feld) {
  const werte = jeContainer.map((takte) => takte.map((takt) => takt[feld]));
  if (werte.some((einer) => einer.length === 0)) return nichtGemessen(KEIN_VOLLER_TAKT);
  if (!werte.every((einer) => einer.some(istZahl))) return nichtGemessen(NICHT_LESBAR);
  const { durchschnitt, hoechst } = fasseAblesungenZusammen(werte.flat(), NICHT_LESBAR);
  return { durchschnittProzent: durchschnitt, hoechstProzent: hoechst };
}

function sammleContainer(container) {
  const ablesungen = container.map(() => []);
  const liesAlle = () => container.forEach((einer, stelle) => ablesungen[stelle].push(leseContainer(einer)));
  return {
    beginn: liesAlle,
    takt: liesAlle,
    ende: async (_ergebnis, endeMs) => {
      const gelesene = await Promise.all(ablesungen.map((einzelne) => Promise.all(einzelne)));
      const jeContainer = gelesene.map((einzelne, stelle) => anteile(container[stelle].grenzen, bisZum(einzelne, endeMs)));
      return { cpu: ueberAlle(jeContainer, "cpu"), speicher: ueberAlle(jeContainer, "speicher") };
    },
  };
}

const endeDerKaufphase = ({ kaeuferBelege }) => Math.max(...kaeuferBelege.map(({ fertigUm }) => fertigUm).filter(istZahl));

function ersatzOhneAntwort({ ersatz: { takteOhneAntwort } }) {
  return takteOhneAntwort.wert > 0 ? [`Ersatz-Server ohne lesbare Antwort, betroffene Messtakte: ${takteOhneAntwort.wert}`] : [];
}

export async function mitRessourcenDesNachbaus({ server, datenbank, servermeldungen, ersatz, abfrage, kerne }, arbeit) {
  const beginnMs = Date.now();
  const quellen = {
    server: sammleContainer(server),
    datenbank: vereine(sammleContainer([datenbank]), sammleDatenbank(datenbank)),
    ersatz: sammleErsatz({ abfrage, ersatz }),
    lasttreiber: sammleLasttreiber(kerne),
  };
  const { ergebnis, ressourcen: gemessen } = await messeImTakt(quellen, arbeit, endeDerKaufphase);
  const gemeldet = await servermeldungen.werte({ beginnMs, endeMs: endeDerKaufphase(ergebnis) });
  const ressourcen = { ...gemessen, server: { ...gemessen.server, ...gemeldet.server }, leitungsplaetze: gemeldet.leitungsplaetze };
  return { ...ergebnis, ...gueltigkeit([...ungueltigWegen(ressourcen), ...ersatzOhneAntwort(ressourcen)]), ressourcen };
}
