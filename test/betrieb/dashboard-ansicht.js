import assert from "node:assert/strict";

import dashboard from "../../docs/betrieb/grafana/dashboard.json" with { type: "json" };
import { prometheus } from "../last/prometheus-nachbau.js";
import { alsZeilen } from "./dashboard-tabelle.js";

const VARIABLE = /\$\{?(\w+)\}?/g;
const MERKMAL = /\{\{(\w+)\}\}/g;
const SICHTBAR = 0;
const ZEITRAUM_OHNE_ANGABE = "now-6h";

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

const zeitraumBeimOeffnen = () => (dashboard.time?.from ?? ZEITRAUM_OHNE_ANGABE).replace("now-", "");

async function antwortAuf({ expr }, { titel, umgebung, zeitraum = zeitraumBeimOeffnen(), reihen }) {
  const abfrage = expr.replaceAll(VARIABLE, (_treffer, name) => (name === "__range" ? zeitraum : gewaehlterWert(name, umgebung)));
  const antwort = await prometheus(reihen)(abfrage).json();
  assert.equal(antwort.status, "success", `${titel}: ${antwort.error}`);
  return antwort.data.result;
}

function alsBeschrifteteWerte(titel, antworten) {
  const werte = antworten.flatMap(({ legendFormat, reihen }) =>
    reihen.map(({ metric, value }) => [legendFormat?.replaceAll(MERKMAL, (_treffer, name) => metric[name] ?? "") ?? titel, Number(value[1])]),
  );
  return Object.fromEntries(werte);
}

export async function zeige(titel, auswahl) {
  const panel = dashboard.panels.find(({ title }) => title === titel);
  assert.ok(panel, `Das Dashboard hat kein Panel „${titel}“`);
  const antworten = await Promise.all(panel.targets.map(async (abfrage) => ({ ...abfrage, reihen: await antwortAuf(abfrage, { ...auswahl, titel }) })));
  if (panel.type !== "table") return alsBeschrifteteWerte(titel, antworten);
  assert.ok(antworten.every(({ format, instant }) => format === "table" && instant === true), `${titel}: Jede Abfrage einer Tabelle braucht format "table" und instant true`);
  return alsZeilen(panel, antworten);
}
