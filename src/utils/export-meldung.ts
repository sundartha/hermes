import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { AggregationTemporality, AggregationType, type PushMetricExporter, type ResourceMetrics } from "@opentelemetry/sdk-metrics";
import { MS_PER_MINUTE } from "./timer.ts";
import { jetztMs } from "./zeitquelle.ts";

const PRAEFIX = "[telemetrie]";

function textFeld(fehler: unknown, feld: string): unknown {
  return typeof fehler === "object" && fehler !== null ? Reflect.get(fehler, feld) : undefined;
}

function grundDesFehlers(fehler: unknown): string {
  const code = textFeld(fehler, "code");
  if (typeof code === "number") return String(code);
  if (typeof code === "string" && code !== "") return code;
  const name = textFeld(fehler, "name");
  return typeof name === "string" && name !== "" ? name : "Error";
}

export function meldeGescheiterteExporte(innerer: PushMetricExporter): PushMetricExporter {
  let letzteMeldungMs: number | undefined;
  const melde = (fehler: unknown) => {
    try {
      const jetzt = jetztMs();
      if (letzteMeldungMs !== undefined && jetzt - letzteMeldungMs < MS_PER_MINUTE) return;
      letzteMeldungMs = jetzt;
      console.warn(`${PRAEFIX} Export der Messwerte gescheitert (${grundDesFehlers(fehler)})`);
    } catch {
      letzteMeldungMs = undefined;
    }
  };
  const umhuellt: PushMetricExporter = {
    export(daten: ResourceMetrics, rueckruf: (ergebnis: ExportResult) => void) {
      innerer.export(daten, (ergebnis) => {
        if (ergebnis.code === ExportResultCode.FAILED) melde(ergebnis.error);
        rueckruf(ergebnis);
      });
    },
    forceFlush: () => innerer.forceFlush(),
    shutdown: () => innerer.shutdown(),
  };
  if (innerer.selectAggregationTemporality) {
    umhuellt.selectAggregationTemporality = (art) => innerer.selectAggregationTemporality?.(art) ?? AggregationTemporality.CUMULATIVE;
  }
  if (innerer.selectAggregation) {
    umhuellt.selectAggregation = (art) => innerer.selectAggregation?.(art) ?? { type: AggregationType.DEFAULT };
  }
  return umhuellt;
}
