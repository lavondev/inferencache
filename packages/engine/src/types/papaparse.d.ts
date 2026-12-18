// A minimal declaration for the part of Papa Parse the engine uses.
//
// @types/papaparse starts with `/// <reference types="node" />`, which would pull Node's globals
// (process, Buffer, require) into the engine and defeat the compiler rule that the engine may
// not touch platform APIs. This file declares only string parsing with a step callback.
declare module "papaparse" {
  export interface ParseError {
    type: string;
    code: string;
    message: string;
    row?: number;
  }
  export interface ParseMeta {
    delimiter: string;
    linebreak: string;
    aborted: boolean;
    truncated: boolean;
    cursor: number;
  }
  export interface ParseStepResult {
    data: string[];
    errors: ParseError[];
    meta: ParseMeta;
  }
  export interface Parser {
    abort(): void;
  }
  export interface ParseConfig {
    delimiter?: string;
    delimitersToGuess?: string[];
    header?: false;
    dynamicTyping?: false;
    skipEmptyLines?: boolean | "greedy";
    preview?: number;
    step?: (results: ParseStepResult, parser: Parser) => void;
  }
  export function parse(input: string, config: ParseConfig): void;
  const Papa: { parse: typeof parse };
  export default Papa;
}
