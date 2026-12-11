import test from "node:test";
import assert from "node:assert/strict";
import { baseColumns, issues, resolveColumns } from "../src/lib/workspace";
import {
  readWorkbook,
  exportRows,
  convert,
  defaultMap,
} from "../src/lib/workspace-excel";

test("employee layout preserves material and zero rates and skips date-only rows", () => {
  const source = {
    headers: [
      "Материал",
      "Дата принятие заказа",
      "Этап",
      "Сумма (cнятых)\n$",
      "дата транзы",
      "процент партнера",
    ],
    fingerprint: "fixture",
    records: [
      { line: 2, cells: ["00000", "13.07", "ОПЛАЧЕН", "4430", "", "0"] },
      { line: 3, cells: ["", "", "", "", "17/09", ""] },
    ],
  };
  const result = convert(
    source,
    defaultMap(source.headers, baseColumns),
    baseColumns,
    "2026",
  );
  assert.equal(result.skipped, 1);
  const r = result.rows[0];
  assert.equal(r.values.material, "00000");
  assert.equal(r.values.dealDate, "2026-07-13");
  assert.equal(r.values.amount, "4430");
  assert.ok(issues(r.values, baseColumns).includes("Выберите этап Laundra"));
  assert.ok(!issues(r.values, baseColumns).includes("Процент партнёра"));
});
test("xlsx round trip preserves field values, strings with leading zeros and version identifiers", async () => {
  const columns = resolveColumns([
    {
      id: "note",
      name: "Моя заметка",
      kind: "text",
      required: false,
      shared: false,
    },
  ]);
  const r = {
    key: "test",
    version: 3,
    dealId: "deal1",
    dealVersion: "2026-10-01T00:00:00.000Z",
    values: { material: "00000", amount: "4430", note: "=1+1" },
  };
  const blob = await exportRows([r], columns);
  const source = await readWorkbook(await blob.arrayBuffer());
  const result = convert(
    source,
    defaultMap(source.headers, columns),
    columns,
    "2026",
  ).rows[0];
  assert.equal(result.key, r.key);
  assert.equal(result.dealId, r.dealId);
  assert.equal(result.version, 3);
  assert.equal(result.values.material, r.values.material);
  assert.equal(result.values.note, r.values.note);
  assert.equal(result.dealVersion, r.dealVersion);
});

test("seven-column workbook handles week labels, inherited dates, formulas and missing amounts", async()=>{
 const {default:Excel}=await import('exceljs'); const book=new Excel.Workbook(),s=book.addWorksheet('Employee');
 s.addRow(['3 НЕДЕЛЯ']);
 s.addRow(['16.11','Partner','Client',1135,908,794,{formula:'E2-F2',result:114},'', 'Оборот за неделю',61471]);
 s.addRow(['','Partner','Second',600,420,240,180]);
 s.addRow(['17.11','Partner','Third',2197,1100,879,221]);
 s.addRow(['18.11','Partner','-',2000,1160,0,1160]);
 s.addRow(['','Partner','Missing',null,null,1335,-1335]);
 s.addRow(['4 НЕДЕЛЯ']);s.addRow(['','Partner','No date',100,90,80,10]);
 const source=await readWorkbook(await book.xlsx.writeBuffer() as ArrayBuffer,true);
 const result=convert(source,defaultMap(source.headers,baseColumns),baseColumns,'2026');
 assert.equal(result.rows.length,6);
 assert.equal(result.rows[1].values.dealDate,'2026-11-16');
 assert.equal(result.rows[5].values.dealDate,'');
 assert.equal(result.rows[0].values.net,'114');
 assert.equal(result.rows[2].values.received,'1100');
 assert.equal(result.rows[2].values.status,'Завершена');
 assert.equal(result.rows[2].values.partnerRate,'0');
 assert.equal(result.rows[2].values.clientRate,'0');
 const full=result.rows[2].values;
 assert.deepEqual(issues(full,baseColumns),[]);
 assert.ok(issues({...full,net:'220'},baseColumns).some(x=>x.includes('Остаток')));
 assert.ok(issues({...result.rows[3].values,status:'Завершена'},baseColumns).includes('Клиент'));
 assert.ok(issues({...result.rows[4].values,status:'Завершена'},baseColumns).includes('Получили'));
 assert.ok(!issues({...full,paid:'0',net:'1100'},baseColumns).length);
});
