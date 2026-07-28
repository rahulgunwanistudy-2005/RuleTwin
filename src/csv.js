import { HttpError } from './errors.js';

export function parseCsv(text, { maxRows = 10_000, maxColumns = 100 } = {}) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new HttpError(400, 'CSV_EMPTY', 'CSV content is empty.');
  }

  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];

    if (quoted) {
      if (character === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      if (field.length > 0) {
        throw new HttpError(400, 'CSV_INVALID_QUOTE', 'A quoted field must begin at the start of a cell.');
      }
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n') {
      row.push(field);
      rows.push(row);
      if (rows.length > maxRows + 1) {
        throw new HttpError(413, 'CSV_TOO_MANY_ROWS', `CSV files may contain at most ${maxRows} data rows.`);
      }
      row = [];
      field = '';
    } else if (character !== '\r') {
      field += character;
    }
  }

  if (quoted) throw new HttpError(400, 'CSV_UNCLOSED_QUOTE', 'CSV contains an unclosed quoted field.');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const headers = rows.shift()?.map((header) => header.trim()) || [];
  if (headers.length === 0 || headers.every((header) => header === '')) {
    throw new HttpError(400, 'CSV_HEADERS_REQUIRED', 'CSV must contain a header row.');
  }
  if (headers.length > maxColumns) {
    throw new HttpError(413, 'CSV_TOO_MANY_COLUMNS', `CSV files may contain at most ${maxColumns} columns.`);
  }
  if (headers.some((header) => header === '')) {
    throw new HttpError(400, 'CSV_EMPTY_HEADER', 'CSV headers cannot be empty.');
  }
  if (new Set(headers).size !== headers.length) {
    throw new HttpError(400, 'CSV_DUPLICATE_HEADER', 'CSV headers must be unique.');
  }

  return rows
    .filter((cells) => cells.some((cell) => cell !== ''))
    .map((cells, rowIndex) => {
      if (cells.length !== headers.length) {
        throw new HttpError(
          400,
          'CSV_COLUMN_COUNT_MISMATCH',
          `CSV row ${rowIndex + 2} contains ${cells.length} columns; expected ${headers.length}.`,
        );
      }
      return Object.fromEntries(headers.map((header, columnIndex) => [header, coerce(cells[columnIndex])]));
    });
}

function coerce(value) {
  const trimmed = value.trim();
  if (trimmed === 'True' || trimmed === 'true') return true;
  if (trimmed === 'False' || trimmed === 'false') return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}
