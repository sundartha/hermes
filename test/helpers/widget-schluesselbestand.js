const SCHLUESSELBESTAND_IM_SKRIPT = /var WIDGET_SCHLUESSEL = (\[.*?\]);/;

export function schluesselbestandAus(html) {
  const treffer = SCHLUESSELBESTAND_IM_SKRIPT.exec(html);
  if (!treffer) throw new Error("Das ausgelieferte Widget enthaelt keinen Schluesselbestand WIDGET_SCHLUESSEL");
  return Object.freeze(JSON.parse(treffer[1]));
}
