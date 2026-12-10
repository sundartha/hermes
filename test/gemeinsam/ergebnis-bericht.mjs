import { relative, resolve } from "node:path";

export default async function* resultReporter(source) {
  const results = {};
  for await (const { type, data } of source) {
    if (type !== "test:complete" || data.nesting !== 0 || resolve(data.name) !== data.file) continue;
    results[relative(process.cwd(), data.file)] = data.details.passed === true;
  }
  yield `${JSON.stringify(results)}\n`;
}
