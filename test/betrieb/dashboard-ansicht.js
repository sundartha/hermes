import assert from "node:assert/strict";

import dashboard from "../../docs/betrieb/grafana/dashboard.json" with { type: "json" };
import { prometheus } from "../last/prometheus-nachbau.js";

const VARIABLE = /\$\{?(\w+)\}?/g;
const MERKMAL = /\{\{(\w+)\}\}/g;
const SICHTBAR = 0;

export const PANELS = dashboard.panels.filter(({ type }) => type !== "row").map(({ title }) => title);

function wahlmoeglichkeiten({ query }) {
  return query.split(",").map((eintrag) => {
    const [name, wert] = eintrag.split(" : ").map((teil) => teil.trim());
    return { name, wert };
  });
}

export function auswahlOben() {
  const sichtbare = (dashboard.templating?.list ?? []).filter(({ hide = SICHTBAR }) => hide === SICHTBAR);
  return sichtbare.map((variable) => {
    const moeglich = wahlmoeglichkeiten(variable);
    return {
      titel: variable.label,
      moeglich: moeglich.map(({ name }) => name),
      voreingestellt: moeglich.find(({ wert }) => wert === variable.current.value)?.name,
      mehrereZugleich: Boolean(variable.multi || variable.includeAll),
    };
  });
}

function gewaehlterWert(variablenname, umgebung) {
  const variable = dashboard.templating?.list.find(({ name }) => name === variablenname);
  assert.ok(variable, `Eine Abfrage nutzt die Auswahl ${variablenname}, die es oben im Dashboard nicht gibt`);
  const gewaehlt = wahlmoeglichkeiten(variable).find(({ name }) => name === umgebung);
  assert.ok(gewaehlt, `Die Auswahl ${variable.label} bietet ${umgebung} nicht an`);
  return gewaehlt.wert;
}

async function werteDerAbfrage({ expr, legendFormat }, { titel, umgebung, reihen }) {
  const abfrage = expr.replaceAll(VARIABLE, (_treffer, name) => gewaehlterWert(name, umgebung));
  const antwort = await prometheus(reihen)(abfrage).json();
  assert.equal(antwort.status, "success", `${titel}: ${antwort.error}`);
  return antwort.data.result.map(({ metric, value }) => [legendFormat?.replaceAll(MERKMAL, (_treffer, name) => metric[name] ?? "") ?? titel, Number(value[1])]);
}

export async function zeige(titel, { umgebung, reihen }) {
  const panel = dashboard.panels.find(({ title }) => title === titel);
  assert.ok(panel, `Das Dashboard hat kein Panel „${titel}“`);
  const werte = await Promise.all(panel.targets.map((abfrage) => werteDerAbfrage(abfrage, { titel, umgebung, reihen })));
  return Object.fromEntries(werte.flat());
}
