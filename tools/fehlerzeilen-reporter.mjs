const NUR_UNTERTESTS_ROT = "subtestsFailed";

function istEigenerFehler({ type, data }) {
  return type === "test:fail" && data.file !== undefined && data.todo === undefined && data.details?.error?.failureType !== NUR_UNTERTESTS_ROT;
}

export default async function* fehlerzeilenReporter(quelle) {
  for await (const ereignis of quelle) {
    if (!istEigenerFehler(ereignis)) continue;
    const { name, file, line, column } = ereignis.data;
    yield `✗ ${name} (${file}:${line ?? 1}:${column ?? 1})\n`;
  }
}
