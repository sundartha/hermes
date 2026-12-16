import { randomUUID } from "node:crypto";

import { config } from "../config.ts";

export const EIGENE_KENNUNG = `${config.telemetry.telemetryInstanceId}:${randomUUID()}`;
