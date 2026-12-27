import { Ajv2020 } from "ajv/dist/2020.js";

const jsonSchema = new Ajv2020({ strict: false });

export const ungueltigesWerkzeugschema = ({ tools = [] }) => tools.find((werkzeug) => !jsonSchema.validateSchema(werkzeug.input_schema));

function schemaDerTexte({ tool_choice: wahl, tools }) {
  const name = wahl.name ?? wahl.function.name;
  const werkzeug = tools.find((eintrag) => (eintrag.name ?? eintrag.function.name) === name);
  const { properties } = werkzeug.input_schema ?? werkzeug.function.parameters;
  return properties.texte;
}

export function uebersetzungNachSchema(anfrage, texte, uebersetze) {
  if (schemaDerTexte(anfrage).type === "array") return texte.map((text) => uebersetze(text));
  return Object.fromEntries(texte.map((text) => [text, uebersetze(text)]));
}
