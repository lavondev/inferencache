import { createContext, useContext } from "react";
import { type Measure, measureFor, type Unit } from "./model";

const MEASURES: Record<Unit, Measure> = {
  tokens: measureFor("tokens"),
  usd: measureFor("usd"),
};

export const measureOf = (unit: Unit): Measure => MEASURES[unit];

/** The unit the subscription views count usage in. Tokens unless the reader picks dollars. */
export const MeasureContext = createContext<Measure>(MEASURES.tokens);

export const useMeasure = (): Measure => useContext(MeasureContext);
