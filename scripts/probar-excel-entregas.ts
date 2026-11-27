/**
 * Genera el Excel de actas de entrega contra Airtable real y verifica la
 * paginación: cada acta cabe en una hoja A4, lleva su salto de página y su
 * membrete PRC-SST-001.
 *
 *   npm run probar:excel-entregas -- <epp|dotacion> <YYYY-MM>
 *
 * Deja el libro en scripts/output/entregas/ (gitignored). Solo lee de Airtable.
 */
import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import { config } from "dotenv";
import { NextRequest } from "next/server";

config({ path: ".env.local" });

async function main() {
  const { generateJWT } = await import("../src/lib/jwt");
  const { GET } = await import("../src/app/api/entregas-epp/exportar/route");
  const tipo = process.argv[2] || "epp";
  const mes = process.argv[3] || new Date().toISOString().slice(0, 7);
  const token = generateJWT({
    idEmpleado: "SCRIPT",
    nombreCompleto: "Script de prueba",
    correoElectronico: "script@sirius.local",
    numeroDocumento: "0",
    tipoPersonal: "Interno",
    ordenNivel: 1,
  });
  const req = new NextRequest(
    `http://localhost:3000/api/entregas-epp/exportar?tipo=${tipo}&mes=${mes}`,
    { headers: { Cookie: `auth_token=${token}` } }
  );
  const res = await GET(req);
  if (!res || !res.ok) {
    console.error("✖", res?.status, res ? await res.text() : "");
    process.exit(1);
  }
  const nombre = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || "x.xlsx";
  const buf = Buffer.from(await res.arrayBuffer());
  const salida = path.join(process.cwd(), "scripts", "output", "entregas", nombre);
  fs.mkdirSync(path.dirname(salida), { recursive: true });
  fs.writeFileSync(salida, buf);
  console.log("✔", salida);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  const ws = wb.worksheets[0];

  // Inicio de cada acta = fila con el membrete (richText «Formato · SG-SST»)
  const inicios: number[] = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const celda = row.getCell(2);
    if (celda.master.address !== celda.address) return; // celda combinada esclava
    const v = celda.value as { richText?: { text: string }[] } | null;
    if (v && typeof v === "object" && v.richText?.[0]?.text.startsWith("Formato · SG-SST")) inicios.push(n);
  });
  const ultima = ws.rowCount;
  // ExcelJS no relee los saltos: se toman del XML de la hoja
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  const saltos = [...xml.matchAll(/<brk id="(\d+)"/g)].map((m) => Number(m[1]));

  const ALTO_IMPRIMIBLE = (842 - 20 - 24) / 0.96; // pt sin escalar
  let fallos = 0;
  inicios.forEach((ini, i) => {
    const fin = (inicios[i + 1] ?? ultima + 1) - 1;
    let alto = 0;
    for (let r = ini; r <= fin; r++) alto += ws.getRow(r).height ?? 15;
    const cabe = alto <= ALTO_IMPRIMIBLE;
    const saltoOk = i === inicios.length - 1 || saltos.includes(fin);
    if (!cabe || !saltoOk) fallos++;
    console.log(
      `  acta ${String(i + 1).padStart(2)} filas ${ini}-${fin}  alto ${alto.toFixed(0)} pt / ${ALTO_IMPRIMIBLE.toFixed(0)}  ${cabe ? "cabe" : "DESBORDA"}  salto ${saltoOk ? "ok" : "FALTA"}`
    );
  });
  console.log(`  actas ${inicios.length}, saltos ${saltos.length}, área ${ws.pageSetup.printArea}, papel ${ws.pageSetup.paperSize}`);
  console.log(`  pie: ${ws.headerFooter.oddFooter}`);
  const fuentes = new Set<string>();
  ws.eachRow((row) => row.eachCell((c) => c.font?.name && fuentes.add(c.font.name)));
  console.log(`  fuentes: ${[...fuentes].join(", ")}  imágenes: ${ws.getImages().length}`);
  if (fallos) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
