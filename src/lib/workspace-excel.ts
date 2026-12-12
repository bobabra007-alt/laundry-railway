import type { Cell } from "exceljs";
import {
  calendar,
  meaningful,
  type Column,
  type SheetRow,
  type Values,
} from "./workspace";
import { calcDeal } from "./money";

const meta = ["ID строки", "ID сделки", "Версия строки", "Версия сделки"];
const norm = (s: string) =>
  s
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[^а-яa-z0-9]/g, "");
const aliases: Record<string, string> = {
  датапринятиезаказа: "dealDate",
  материал: "material",
  дататранзы: "transactionDate",
  процентпартнера: "partnerRate",
  процентклиента: "clientRate",
  суммаснятых: "amount",
  суммаcнятых: "amount",
  название: "title",
  дата: "dealDate", сняли: "amount", получили: "received", выплатили: "paid", остатокчистыми: "net",

};
const employeeHeaders = ["Дата", "Партнер", "Клиент", "Сняли", "Получили", "Выплатили", "Остаток (чистыми)"];
export const employeeKeys = ["dealDate", "partner", "client", "amount", "received", "paid", "net"];
const reportHeaders = [
  ["дата"], ["партнер"], ["клиент"], ["сняли", "сумма"],
  ["получили", "полученоотпартнера"], ["выплатили", "клиенту"],
  ["остатокчистыми", "осталось", "прибыль"],
];

export type Source = {
  employeeLayout?: boolean;
  headers: string[];
  records: { line: number; cells: string[] }[];
  fingerprint: string;
};
function readCell(cell: Cell): string {
  const v = cell.value;
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && cell.numFmt?.includes("%"))
    return String(+(v * 100).toFixed(8));
  if (typeof v === "number" && /^0{2,}$/.test(cell.numFmt || ""))
    return String(v).padStart(cell.numFmt.length, "0");
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
    if ("result" in v) return String(v.result ?? "");
    return "";
  }
  return String(v).trim();
}
export async function readWorkbook(buffer: ArrayBuffer, employeeLayout = false): Promise<Source> {
  if (buffer.byteLength > 5 * 1024 * 1024)
    throw new Error("Максимальный размер XLSX — 5 МБ.");
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook();
  await book.xlsx.load(buffer);
  const sheet = book.worksheets[0];
  if (!sheet) throw new Error("Пустая книга");
  if (sheet.rowCount > 15000 || sheet.columnCount > 120)
    throw new Error("До 15 000 строк и 120 колонок на лист.");
  // Require the entire signature so a regular workspace export stays editable.
  let headerLine = 1;
  while (headerLine < sheet.rowCount && headerLine < 20) {
    const row = sheet.getRow(headerLine);
    const first = readCell(row.getCell(1));
    if ((first && !/недел/i.test(first)) || row.actualCellCount > 1) break;
    headerLine++;
  }
  const header = sheet.getRow(headerLine);
  const labels = employeeHeaders.map((_, i) => readCell(header.getCell(i + 1)));
  const report = reportHeaders.every((names, i) => names.includes(norm(labels[i])));
  if (employeeLayout || report) {
    const records: Source["records"] = [];
    let date = "";
    sheet.eachRow((row,line)=>{
      if (report && line <= headerLine) return;
      const cells=Array.from({length:7},(_,i)=>readCell(row.getCell(i+1)));
      if(!cells.some(Boolean)) return;
      if(/недел|итого|оборот|прибыль/i.test(cells[0]) || norm(cells[0]) === "дата") {date="";return;}
      if(cells[0]) date=cells[0];
      if(!cells.slice(1).some(Boolean)) return;
      cells[0] ||= date;
      // Comments and totals to the right of the seven source columns are not deals.
      records.push({line,cells});
    });
    const hash=await crypto.subtle.digest("SHA-256",buffer);
    return {employeeLayout:true,headers:report ? labels : employeeHeaders,records,fingerprint:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")};
  }
  const headers: string[] = [];
  sheet.getRow(1).eachCell((cell, i) => {
    headers[i - 1] = readCell(cell);
  });
  const records: Source["records"] = [];
  sheet.eachRow((row, line) => {
    if (line === 1) return;
    const cells = headers.map((_, i) => readCell(row.getCell(i + 1)));
    if (cells.some(Boolean)) records.push({ line, cells });
  });
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  return {
    headers,
    records,
    fingerprint: Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(""),
  };
}
export function defaultMap(headers: string[], columns: Column[]) {
  if (headers.length === 7 && reportHeaders.every((names, i) => names.includes(norm(headers[i] || "")))) return [...employeeKeys];
  return headers.map((h) =>
    meta.includes(h)
      ? h
      : columns.find((c) => norm(c.name) === norm(h))?.key ||
        aliases[norm(h)] ||
        "",
  );
}
// Only repair untouched drafts of the identical file and physical line.
export function employeeImportRows(incoming: SheetRow[], existing: SheetRow[]) {
  const byKey = new Map(existing.map(row => [row.key, row]));
  return incoming.flatMap(row => {
    const prev = byKey.get(row.key);
    if (!prev) return [row];
    if (!row.key.startsWith("xlsx-") || prev.dealId || prev.version !== 1 ||
        row.dealId || row.version) return [];
    const values = { ...prev.values };
    let changed = false;
    for (const [key, value] of Object.entries(row.values)) {
      if (!value?.trim()) continue;
      if (values[key]?.trim()) {
        if (values[key].trim() !== value.trim()) return [];
      } else {
        values[key] = value;
        changed = true;
      }
    }
    return changed ? [{ ...prev, values }] : [];
  });
}

export function convert(
  source: Source,
  mapping: string[],
  columns: Column[],
  year: string,
) {
  const rows: SheetRow[] = [];
  let skipped = 0;
  if (new Set(mapping.filter(Boolean)).size !== mapping.filter(Boolean).length)
    throw new Error("Два столбца назначены одному полю");
  for (const record of source.records) {
    const values: Values = {};
    const info: Values = {};
    mapping.forEach((k, i) => {
      if (!k) return;
      const v = record.cells[i] || "";
      if (meta.includes(k)) {
        info[k] = v;
        return;
      }
      values[k] =
        columns.find((c) => c.key === k)?.kind === "date"
          ? calendar(v, year)
          : v;
    });
    if(source.employeeLayout) {
      values.status = "Завершена";
      values.partnerRate = "0";
      values.clientRate = "0";
      for(const k of ["amount","received","paid","net"]) if(values[k]) values[k]=values[k].replace(/[\s\u00a0]/g,"").replace(",",".");
      if(values.client === "-") values.client = "";
      values.title ||= values.client ? `${values.client} · ${values.dealDate}` : "";
      values.material ||= values.client || "";
      values.transactionDate ||= values.dealDate;
    }
    if (!meaningful(values)) {
      skipped++;
      continue;
    }
    rows.push({
      key: info[meta[0]] || "xlsx-" + source.fingerprint + "-" + record.line,
      dealId: info[meta[1]] || "",
      version: Number(info[meta[2]] || 0),
      dealVersion: info[meta[3]] || "",
      values,
    });
  }
  return { rows, skipped };
}
export async function exportRows(rows: SheetRow[], columns: Column[]) {
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook(),
    s = book.addWorksheet("Моя таблица");
  s.addRow([...columns.map((c) => c.name), "Расчётная прибыль", ...meta]);
  for (const r of rows) {
    const v = r.values;
    const money = ["amount", "partnerRate", "clientRate"].map((k) =>
      v[k]?.trim() ? Number(v[k].replace(",", ".")) : NaN,
    );
    const row = s.addRow([
      ...columns.map((c) => {
        const text = v[c.key] ?? "";
        if (
          c.kind === "number" &&
          text.trim() &&
          Number.isFinite(Number(text.replace(",", ".")))
        ) {
          const n = Number(text.replace(",", "."));
          return c.key.endsWith("Rate") ? n / 100 : n;
        }
        return text;
      }),
      v.received?.trim() && v.paid?.trim() ? +(Number(v.received.replace(",","."))-Number(v.paid.replace(",","."))).toFixed(2) : money.every(Number.isFinite)
        ? calcDeal(money[0], money[1], money[2]).fee
        : "",
      r.key,
      r.dealId,
      r.version,
      r.dealVersion,
    ]);
    columns.forEach((c, i) => {
      if (c.key.endsWith("Rate")) row.getCell(i + 1).numFmt = "0.00%";
    });
  }
  s.views = [{ state: "frozen", ySplit: 1 }];
  s.columns.forEach((c) => {
    c.width = 23;
  });
  s.getRow(1).font = { bold: true };
  const bytes = await book.xlsx.writeBuffer();
  return new Blob([new Uint8Array(bytes)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}
