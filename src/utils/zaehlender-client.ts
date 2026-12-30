import pg from "pg";
import { zaehleDatenbankanweisung } from "./betriebsmessung.ts";

type Rueckgabe = ReturnType<typeof Reflect.apply>;

export class ZaehlenderClient extends pg.Client {
  override query(...argumente: unknown[]): Rueckgabe {
    zaehleDatenbankanweisung();
    const sende = super.query.bind(this);
    return Reflect.apply(sende, undefined, argumente);
  }
}
