/**
 * Thin CSV/TSV parsing adapter backed by PapaParse (`papaparse`).
 *
 * Isolates delimiter parsing behind a narrow `CsvParser` port so callers do not
 * depend on `papaparse` directly and the parser can be swapped or mocked cleanly.
 */

import Papa from 'papaparse';

export interface CsvParseOptions {
  readonly delimiter?: string;
  readonly maxRows?: number;
}

export interface CsvParser {
  parseRows(raw: string, options?: CsvParseOptions): string[][];
}

/** Create a `CsvParser` powered by PapaParse. */
export function createPapaCsvParser(): CsvParser {
  return {
    parseRows(raw: string, options: CsvParseOptions = {}): string[][] {
      if (raw === '') return [];
      const result = Papa.parse<string[]>(raw, {
        delimiter: options.delimiter ?? '',
        ...(options.maxRows !== undefined ? { preview: options.maxRows } : {}),
        header: false,
        skipEmptyLines: false,
      });

      const rows = result.data.map((row) => (Array.isArray(row) ? row : [String(row ?? '')]));
      if (
        (raw.endsWith('\n') || raw.endsWith('\r')) &&
        rows.length > 0 &&
        rows[rows.length - 1]?.length === 1 &&
        rows[rows.length - 1]?.[0] === ''
      ) {
        rows.pop();
      }
      if (options.maxRows !== undefined && rows.length > options.maxRows) {
        return rows.slice(0, options.maxRows);
      }
      return rows;
    },
  };
}

export const csvParser: CsvParser = createPapaCsvParser();

export function parseCsvRows(raw: string, options?: CsvParseOptions): string[][] {
  return csvParser.parseRows(raw, options);
}
