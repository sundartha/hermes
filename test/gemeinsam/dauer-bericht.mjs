import { relative, resolve } from "node:path";

export default async function* durationReporter(source) {
  const durations = {};
  for await (const { type, data } of source) {
    if (type !== "test:complete" || data.nesting !== 0 || resolve(data.name) !== data.file) continue;
    durations[relative(process.cwd(), data.file)] = Math.round(data.details.duration_ms);
  }
  yield `${JSON.stringify(durations)}\n`;
}
