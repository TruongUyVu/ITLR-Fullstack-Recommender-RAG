const JSZip = require("jszip");

const maxCsvBytes = 8 * 1024 * 1024;
const maxCsvFiles = 128;
const bom = Buffer.from("\uFEFF", "utf8");

function line(values) {
  // PostgreSQL CSV distinguishes SQL NULL (unquoted empty) from an empty string.
  return values.map((value) => value === null ? "" : '"' + String(value).replaceAll('"', '""') + '"').join(",") + "\r\n";
}

function fileLabel(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
}

function createPreviewCsv() {
  const zip = new JSZip();
  let bytes = 0;
  let files = 0;
  let error;

  function fits(size) {
    if (error) return false;
    if (bytes + size > maxCsvBytes || files >= maxCsvFiles) {
      error = "large";
      return false;
    }
    return true;
  }

  function add(name, content) {
    if (!fits(content.length)) return;
    zip.file(name, content);
    bytes += content.length;
    files += 1;
  }

  function addRows(name, headers, rows) {
    const parts = [bom, Buffer.from(line(headers))];
    let size = parts[0].length + parts[1].length;
    if (!fits(size)) return;
    for (const row of rows) {
      const part = Buffer.from(line(row));
      size += part.length;
      if (!fits(size)) return;
      parts.push(part);
    }
    add(name, Buffer.concat(parts, size));
  }

  return {
    get available() { return !error; },
    async addInput(db, table, index) {
      if (!fits(bom.length)) return;
      // Bound the blob before materializing the CSV. The final limit uses its exact byte size.
      const { rows: [{ total }] } = await db.query(
        `SELECT COALESCE(sum(pg_catalog.octet_length((source.*)::text)), 0) AS total FROM ${table.qualified} AS source`,
      );
      if (Number(total) > (maxCsvBytes - bytes) * 2) {
        error = "large";
        return;
      }
      const { blob } = await db.query(`COPY (SELECT * FROM ${table.qualified}) TO '/dev/blob' WITH (FORMAT csv, HEADER true)`);
      if (!blob) throw new Error("Missing CSV blob");
      if (fits(bom.length + blob.size)) {
        const name = "du-lieu-dau-vao/" + (index + 1) + "-" + fileLabel(table.schema) + "." + fileLabel(table.name) + ".csv";
        add(name, Buffer.concat([bom, Buffer.from(await blob.arrayBuffer())]));
      }
    },
    limit() { error = "large"; },
    fail() { error ??= "unavailable"; },
    async finish(answer) {
      if (answer.error) return { csvError: "answer" };
      if (!error) {
        for (const [index, table] of answer.tables.entries()) {
          addRows("ket-qua-dap-an/ket-qua-" + (index + 1) + ".csv", table.fields.map(({ name }) => name), table.rows);
          if (error) break;
        }
        if (!answer.tables.length) addRows("ket-qua-dap-an/tong-ket.csv", ["so_dong_thay_doi"], [[answer.affectedRows]]);
      }
      if (error) return { csvError: error };
      try {
        return { archive: await zip.generateAsync({ type: "base64", compression: "DEFLATE", compressionOptions: { level: 3 } }) };
      } catch {
        return { csvError: "unavailable" };
      }
    },
  };
}

module.exports = { createPreviewCsv, maxCsvFiles };
