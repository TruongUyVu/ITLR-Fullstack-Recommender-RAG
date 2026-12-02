import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";

function csvLine(values: string[]) {
  return values.map((value) => {
    // Quoted CSV fields can still be formulas when opened in a spreadsheet.
    const text = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u.test(value) ? "'" + value : value;
    return '"' + text.replaceAll('"', '""') + '"';
  }).join(",") + "\r\n";
}

export function csvDownloadHeaders(res: Response, filename: string) {
  return res.attachment(filename).type("text/csv; charset=utf-8");
}

export async function sendCsv<Row>(
  res: Response, filename: string, batches: AsyncGenerator<Row[], void>,
  headers: string[], cells: (entry: Row) => string[],
): Promise<number | null> {
  try {
    const first = await batches.next();
    if (res.destroyed) return null;
    csvDownloadHeaders(res, filename);
    let rowCount = 0;
    async function* csv() {
      yield "\uFEFF" + csvLine(headers);
      for (let batch = first; !batch.done; batch = await batches.next()) {
        const text = batch.value.map((entry) => csvLine(cells(entry))).join("");
        rowCount += batch.value.length;
        yield text;
      }
    }
    await pipeline(Readable.from(csv(), { objectMode: false }), res);
    return rowCount;
  } finally {
    await batches.return();
  }
}
