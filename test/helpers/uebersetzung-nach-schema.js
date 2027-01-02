import { Ajv2020 } from "ajv/dist/2020.js";

const jsonSchema = new Ajv2020({ strict: false });

export const ungueltigesWerkzeugschema = ({ tools = [] }) => tools.find((werkzeug) => !jsonSchema.validateSchema(werkzeug.input_schema));

function schemaDerTexte({ tool_choice: wahl, tools }) {
  const name = wahl.name ?? wahl.function.name;
  const werkzeug = tools.find((eintrag) => (eintrag.name ?? eintrag.function.name) === name);
  const { properties } = werkzeug.input_schema ?? werkzeug.function.parameters;
  return properties.texte;
}

const unuebersetztWieBeimEchtenModell = (texte) => texte;

const verlangtText = (schema) => schema?.type === "string";

export function uebersetzungNachSchema(anfrage, texte, uebersetze) {
  const { type: form, items: eintrag, additionalProperties: wert } = schemaDerTexte(anfrage);
  const uebersetztWennTextVerlangt = (schema, text) => (verlangtText(schema) ? uebersetze(text) : null);
  if (form === "object") return Object.fromEntries(texte.map((text) => [text, uebersetztWennTextVerlangt(wert, text)]));
  if (form === "array" && eintrag.type === "object") {
    return texte.map((text) => ({ original: text, translation: uebersetztWennTextVerlangt(eintrag.properties.translation, text) }));
  }
  return unuebersetztWieBeimEchtenModell(texte);
}
