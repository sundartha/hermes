import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { HTTP_BAD_REQUEST, HTTP_SERVER_ERROR } from "./http.ts";

const FEHLERART = z.string().min(1);
const ABGELEHNTER_KOERPER = z.object({
  status: z.number().gte(HTTP_BAD_REQUEST).lt(HTTP_SERVER_ERROR),
  type: FEHLERART.nullish().catch(null),
});
export type AbgelehnterKoerper = z.infer<typeof ABGELEHNTER_KOERPER>;

export const withParserErrors =
  (parser: RequestHandler, beiAblehnung?: (ablehnung: AbgelehnterKoerper, req: Request) => void): RequestHandler =>
  (req, res, next) => {
    parser(req, res, (err?: unknown) => {
      if (!err) {
        next();
        return;
      }
      const ablehnung = ABGELEHNTER_KOERPER.safeParse(err).data;
      if (!ablehnung) {
        next(err);
        return;
      }
      beiAblehnung?.(ablehnung, req);
      res.status(ablehnung.status).json({ error: ablehnung.type?.replaceAll(".", "_") ?? "bad_request" });
    });
  };
