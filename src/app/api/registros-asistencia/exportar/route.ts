import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import ExcelJS from "exceljs";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { resolverCargosVigentes } from "@/lib/cargosVigentes";
import { formatearFecha, formatearHora } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  EMU_POR_PX,
  aplicarMembrete,
  bandaEncabezado,
  configurarHoja,
  estiloCelda,
  estiloEtiqueta,
  estiloValor,
  filaEncabezado,
  filasMembrete,
  tituloSeccion,
  valorCelda,
} from "@/lib/documentos/excel";

// ══════════════════════════════════════════════════════════
// AES-256-CBC Descifrado
// ══════════════════════════════════════════════════════════
const AES_SECRET = process.env.AES_SIGNATURE_SECRET || "";

function decryptAES(encryptedStr: string): string {
  const [ivB64, encB64] = encryptedStr.split(":");
  if (!ivB64 || !encB64) throw new Error("Formato de cifrado inválido");
  const key = crypto.createHash("sha256").update(AES_SECRET).digest();
  const iv = Buffer.from(ivB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  let decrypted = decipher.update(encB64, "base64", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableListResponse {
  records: AirtableRecord[];
}

// ══════════════════════════════════════════════════════════
// Conversión de firma PNG (blanca → negra transparente)
// ══════════════════════════════════════════════════════════
function convertSignatureToBlackTransparent(base64Data: string): string {
  const buf = Buffer.from(base64Data, "base64");
  try {
    const zlib = require("zlib");
    if (buf[0] !== 0x89 || buf[1] !== 0x50) return base64Data;

    let width = 0, height = 0, bitDepth = 0, colorType = 0;
    const idatChunks: Buffer[] = [];
    let pos = 8;

    while (pos < buf.length) {
      const len = buf.readUInt32BE(pos);
      const type = buf.toString("ascii", pos + 4, pos + 8);
      if (type === "IHDR") {
        width = buf.readUInt32BE(pos + 8);
        height = buf.readUInt32BE(pos + 12);
        bitDepth = buf[pos + 16];
        colorType = buf[pos + 17];
      } else if (type === "IDAT") {
        idatChunks.push(buf.slice(pos + 8, pos + 8 + len));
      }
      pos += 12 + len;
    }

    if (bitDepth !== 8 || colorType !== 6) return base64Data;

    const compressed = Buffer.concat(idatChunks);
    const raw = zlib.inflateSync(compressed);
    const stride = 1 + width * 4;
    const pixels = Buffer.alloc(width * height * 4);

    for (let y = 0; y < height; y++) {
      const filterType = raw[y * stride];
      for (let x = 0; x < width * 4; x++) {
        const rawIdx = y * stride + 1 + x;
        let val = raw[rawIdx];
        const a = x >= 4 ? pixels[y * width * 4 + x - 4] : 0;
        const b = y > 0 ? pixels[(y - 1) * width * 4 + x] : 0;
        const c = (x >= 4 && y > 0) ? pixels[(y - 1) * width * 4 + x - 4] : 0;
        switch (filterType) {
          case 0: break;
          case 1: val = (val + a) & 0xff; break;
          case 2: val = (val + b) & 0xff; break;
          case 3: val = (val + Math.floor((a + b) / 2)) & 0xff; break;
          case 4: {
            const p = a + b - c;
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc) ? b : c;
            val = (val + pr) & 0xff;
            break;
          }
        }
        pixels[y * width * 4 + x] = val;
      }
    }

    let totalBrightness = 0, visiblePixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 20) {
        totalBrightness += pixels[i] + pixels[i + 1] + pixels[i + 2];
        visiblePixels++;
      }
    }
    const avgBrightness = visiblePixels > 0 ? totalBrightness / (visiblePixels * 3) : 0;

    if (avgBrightness > 180) {
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 0) {
          pixels[i] = 255 - pixels[i];
          pixels[i + 1] = 255 - pixels[i + 1];
          pixels[i + 2] = 255 - pixels[i + 2];
        }
      }
    }

    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], al = pixels[i + 3];
      if (al > 250 && r > 245 && g > 245 && b > 245) {
        pixels[i + 3] = 0;
      }
    }

    const processed = Buffer.alloc(raw.length);
    for (let y = 0; y < height; y++) {
      processed[y * stride] = 0;
      pixels.copy(processed, y * stride + 1, y * width * 4, (y + 1) * width * 4);
    }

    const newCompressed = zlib.deflateSync(processed);
    const crc32Table: number[] = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crc32Table[n] = c >>> 0;
    }
    const crc32 = (data: Buffer): number => {
      let c = 0xffffffff;
      for (let i = 0; i < data.length; i++) c = (c >>> 8) ^ crc32Table[(c ^ data[i]) & 0xff];
      return (c ^ 0xffffffff) >>> 0;
    };

    const chunks: Buffer[] = [];
    chunks.push(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const ihdr = Buffer.alloc(25);
    ihdr.writeUInt32BE(13, 0); ihdr.write("IHDR", 4);
    ihdr.writeUInt32BE(width, 8); ihdr.writeUInt32BE(height, 12);
    ihdr[16] = 8; ihdr[17] = 6; ihdr[18] = 0; ihdr[19] = 0; ihdr[20] = 0;
    ihdr.writeUInt32BE(crc32(ihdr.slice(4, 21)), 21);
    chunks.push(ihdr);
    const idatHeader = Buffer.alloc(8);
    idatHeader.writeUInt32BE(newCompressed.length, 0); idatHeader.write("IDAT", 4);
    const idatCrcData = Buffer.concat([Buffer.from("IDAT"), newCompressed]);
    const idatCrc = Buffer.alloc(4);
    idatCrc.writeUInt32BE(crc32(idatCrcData), 0);
    chunks.push(idatHeader, newCompressed, idatCrc);
    chunks.push(Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]));
    return Buffer.concat(chunks).toString("base64");
  } catch {
    return base64Data;
  }
}

// ══════════════════════════════════════════════════════════
// Formato FT-SST-021 — estándar PRC-SST-001 v02
// ══════════════════════════════════════════════════════════
const FORMATO = FORMATOS.ASISTENCIA;

const TOTAL_COLS = 5; // ITEM, NOMBRE, CEDULA, LABOR, FIRMA
const MIN_ROWS = 30;
const SIGNATURE_ROW_HEIGHT = 80; // pt
/** Ancho en píxeles de la columna FIRMA (36 caracteres ≈ 36·7 + 5). */
const COL_FIRMA_PX = 257;
const FIRMA_W = 220;
const FIRMA_H = 70;

/** Inserta la firma centrada en la celda FIRMA de la fila indicada. */
function insertarFirma(
  workbook: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  fila: number,
  signatureDataUrl: string
): void {
  const matches = signatureDataUrl.match(/^data:image\/(png|jpeg|jpg|gif);base64,(.+)$/);
  if (!matches) return;
  const extension = matches[1] === "jpg" ? "jpeg" : matches[1];
  let base64Data = matches[2];
  if (extension === "png") base64Data = convertSignatureToBlackTransparent(base64Data);
  const imageId = workbook.addImage({ base64: base64Data, extension: extension as "png" | "jpeg" | "gif" });
  const altoFilaPx = (SIGNATURE_ROW_HEIGHT * 4) / 3;
  ws.addImage(imageId, {
    tl: {
      nativeCol: TOTAL_COLS - 1,
      nativeColOff: Math.round(((COL_FIRMA_PX - FIRMA_W) / 2) * EMU_POR_PX),
      nativeRow: fila - 1,
      nativeRowOff: Math.round(((altoFilaPx - FIRMA_H) / 2) * EMU_POR_PX),
    } as unknown as ExcelJS.Anchor,
    ext: { width: FIRMA_W, height: FIRMA_H },
    editAs: "oneCell",
  });
}

/** Etiqueta en una celda (o rango) y valor en otra (o rango). */
function parEtiquetaValor(
  ws: ExcelJS.Worksheet,
  fila: number,
  etiqueta: [number, number],
  valor: [number, number],
  textoEtiqueta: string,
  textoValor: string | number | null | undefined
): void {
  if (etiqueta[1] > etiqueta[0]) ws.mergeCells(fila, etiqueta[0], fila, etiqueta[1]);
  if (valor[1] > valor[0]) ws.mergeCells(fila, valor[0], fila, valor[1]);
  const cE = ws.getCell(fila, etiqueta[0]);
  cE.value = textoEtiqueta;
  for (let c = etiqueta[0]; c <= etiqueta[1]; c++) estiloEtiqueta(ws.getCell(fila, c));
  const cV = ws.getCell(fila, valor[0]);
  cV.value = valorCelda(textoValor);
  for (let c = valor[0]; c <= valor[1]; c++) estiloValor(ws.getCell(fila, c));
}

// ══════════════════════════════════════════════════════════
// POST /api/registros-asistencia/exportar
// Genera el Excel FT-SST-021 para un registro de asistencia
// Body: { registroRecordId: string }
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { registroRecordId } = await request.json();
    if (!registroRecordId) {
      return NextResponse.json(
        { success: false, message: "registroRecordId es requerido" },
        { status: 400 }
      );
    }

    const {
      eventosCapacitacionTableId,
      eventosCapacitacionFields: evtF,
      asistenciaCapacitacionesTableId,
      asistenciaCapacitacionesFields: asisF,
      programacionCapacitacionesTableId,
      programacionCapacitacionesFields: progF,
      capacitacionesTableId,
      capacitacionesFields: capF,
    } = airtableSGSSTConfig;
    const sgHeaders = getSGSSTHeaders();

    // Helper: strip diacritics for accent-insensitive comparison
    const stripAccents = (s: string) =>
      s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();

    // 1. Fetch cabecera
    const cabeceraUrl = `${getSGSSTUrl(eventosCapacitacionTableId)}/${registroRecordId}?returnFieldsByFieldId=true`;
    const cabeceraResponse = await fetch(cabeceraUrl, { headers: sgHeaders, cache: "no-store" });
    if (!cabeceraResponse.ok) {
      return NextResponse.json(
        { success: false, message: "Registro no encontrado" },
        { status: 404 }
      );
    }
    const cabecera: AirtableRecord = await cabeceraResponse.json();
    const cf = cabecera.fields;
    const temasRaw = (cf[evtF.TEMAS_TRATADOS] as string) || "";

    // 1b. Fetch capacitación names via Programación → Capacitaciones
    const progIds = (cf[evtF.PROGRAMACION_LINK] as string[]) || [];
    let nombreEvento = "Evento";

    if (progIds.length > 0) {
      // Fetch programación records
      const progFormula = `OR(${progIds.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
      const progParams = new URLSearchParams({
        filterByFormula: progFormula,
        pageSize: "20",
        returnFieldsByFieldId: "true",
      });
      const progRes = await fetch(
        `${getSGSSTUrl(programacionCapacitacionesTableId)}?${progParams.toString()}`,
        { headers: sgHeaders, cache: "no-store" },
      );

      if (progRes.ok) {
        const progData: AirtableListResponse = await progRes.json();

        // Collect unique capacitación IDs
        const capIdSet = new Set<string>();
        const progCapMap = new Map<string, { identificador: string; capIds: string[] }>();
        for (const rec of progData.records) {
          const ident = (rec.fields[progF.IDENTIFICADOR] as string) || "";
          const caps = (rec.fields[progF.CAPACITACION_LINK] as string[]) || [];
          progCapMap.set(rec.id, { identificador: ident, capIds: caps });
          caps.forEach((cid) => capIdSet.add(cid));
        }

        // Fetch capacitación names
        const capNames = new Map<string, string>();
        if (capIdSet.size > 0) {
          const capFormula = `OR(${[...capIdSet].map((id) => `RECORD_ID()='${id}'`).join(",")})`;
          const capParams = new URLSearchParams({
            filterByFormula: capFormula,
            pageSize: "50",
            returnFieldsByFieldId: "true",
          });
          capParams.append("fields[]", capF.NOMBRE);
          const capRes = await fetch(
            `${getSGSSTUrl(capacitacionesTableId)}?${capParams.toString()}`,
            { headers: sgHeaders, cache: "no-store" },
          );
          if (capRes.ok) {
            const capData: AirtableListResponse = await capRes.json();
            for (const rec of capData.records) {
              capNames.set(rec.id, (rec.fields[capF.NOMBRE] as string) || "");
            }
          }
        }

        // Build event name: "PROG-ID · Nombre" for each programación
        const lines: string[] = [];
        for (const pid of progIds) {
          const info = progCapMap.get(pid);
          if (!info) continue;
          const capName = info.capIds.map((cid) => capNames.get(cid) || "").filter(Boolean).join(", ");
          lines.push(`${info.identificador} · ${capName || "Sin nombre"}`);
        }
        if (lines.length > 0) {
          nombreEvento = lines.join("\n");
        }
      }
    }

    // Fallback if no programación data
    if (nombreEvento === "Evento") {
      nombreEvento = temasRaw.split("\n")[0].replace(/^[-•]\s*/, "").trim() || "Evento";
    }

    // 2. Fetch detalles (asistentes)
    const detalleIds = (cf[evtF.ASISTENCIA_LINK] as string[]) || [];
    let asistentes: AirtableRecord[] = [];

    if (detalleIds.length > 0) {
      const formula = `OR(${detalleIds.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
      const detalleUrl = getSGSSTUrl(asistenciaCapacitacionesTableId);
      const params = new URLSearchParams({
        filterByFormula: formula,
        pageSize: "100",
        returnFieldsByFieldId: "true",
      });
      const detalleResponse = await fetch(`${detalleUrl}?${params.toString()}`, {
        headers: sgHeaders,
        cache: "no-store",
      });
      if (detalleResponse.ok) {
        const detalleData: AirtableListResponse = await detalleResponse.json();
        asistentes = detalleData.records;
      }
    }

    // Cargo vigente en Nómina Core; el LABOR guardado queda como respaldo
    const cargosVigentes = await resolverCargosVigentes(
      asistentes.map((a) => (a.fields[asisF.CEDULA] as string) || "")
    );

    // 3. Construir Excel
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Sirius SG-SST";
    workbook.created = new Date();

    const ws = workbook.addWorksheet("Registro Asistencia", {
      properties: { defaultColWidth: 16 },
    });

    // Columnas: ITEM | NOMBRES Y APELLIDOS | No. DE CÉDULA | LABOR | FIRMA
    // La columna A también lleva las etiquetas del bloque de datos y el logo.
    ws.columns = [
      { width: 15 }, // A - ITEM / etiquetas / logo
      { width: 30 }, // B - NOMBRES Y APELLIDOS
      { width: 18 }, // C - No. DE CÉDULA
      { width: 22 }, // D - LABOR
      { width: 36 }, // E - FIRMA
    ];

    // ── Membrete institucional ──────────────────────────
    let row = aplicarMembrete(workbook, ws, FORMATO, {
      logo: [1, 1],
      titulo: [2, 4],
      datos: [5, 5],
    });

    // ── Datos del evento ────────────────────────────────
    tituloSeccion(ws, row, 1, TOTAL_COLS, "Datos del evento");
    row++;

    parEtiquetaValor(ws, row, [1, 1], [2, TOTAL_COLS], "EVENTO", nombreEvento);
    const eventLines = (nombreEvento || "").split("\n").length;
    ws.getRow(row).height = Math.max(22, eventLines * 15);
    row++;

    const fechaRaw = (cf[evtF.FECHA] as string) || "";
    parEtiquetaValor(ws, row, [1, 1], [2, 2], "FECHA", formatearFecha(fechaRaw));
    parEtiquetaValor(ws, row, [3, 3], [4, TOTAL_COLS], "HORA DE INICIO", formatearHora((cf[evtF.HORA_INICIO] as string) || ""));
    ws.getRow(row).height = 20;
    row++;

    parEtiquetaValor(ws, row, [1, 1], [2, 2], "CIUDAD", (cf[evtF.CIUDAD] as string) || "");
    parEtiquetaValor(ws, row, [3, 3], [4, TOTAL_COLS], "DURACIÓN", (cf[evtF.DURACION] as string) || "");
    ws.getRow(row).height = 20;
    row++;

    parEtiquetaValor(ws, row, [1, 1], [2, TOTAL_COLS], "LUGAR", (cf[evtF.LUGAR] as string) || "");
    ws.getRow(row).height = 20;
    row++;

    // ÁREA y TIPO: cada opción con su casilla (marcada si es la del evento)
    const opcionesCols = [2, 3, 4, 5];
    const filaOpciones = (etiqueta: string, valor: string, opciones: string[]) => {
      const cE = ws.getCell(row, 1);
      cE.value = etiqueta;
      estiloEtiqueta(cE);
      opciones.forEach((opcion, idx) => {
        const cell = ws.getCell(row, opcionesCols[idx]);
        const marcada = stripAccents(valor) === opcion;
        cell.value = `${marcada ? "☑" : "☐"}  ${opcion}`;
        estiloValor(cell);
        if (marcada) cell.font = { ...cell.font, bold: true };
      });
      ws.getRow(row).height = 20;
      row++;
    };
    filaOpciones("ÁREA", (cf[evtF.AREA] as string) || "", ["OPERACIONES", "GERENCIA", "SG-SST", "OTRO"]);
    filaOpciones("TIPO", (cf[evtF.TIPO] as string) || "", ["INDUCCION", "CAPACITACION", "CHARLA", "CAPACITACION/CHARLA"]);

    // ── Temas tratados ──────────────────────────────────
    bandaEncabezado(ws, row, 1, TOTAL_COLS, "TEMAS TRATADOS");
    row++;

    ws.mergeCells(row, 1, row + 2, TOTAL_COLS);
    const temasCell = ws.getCell(row, 1);
    temasCell.value = valorCelda(temasRaw);
    for (let r2 = row; r2 <= row + 2; r2++) {
      ws.getRow(r2).height = 18;
      for (let c = 1; c <= TOTAL_COLS; c++) estiloValor(ws.getCell(r2, c));
    }
    temasCell.alignment = { vertical: "top", horizontal: "left", wrapText: true };
    row += 4;

    // ── Encabezado de la tabla de asistentes ────────────
    const colHeaders = ["ITEM", "NOMBRES Y APELLIDOS", "No. DE CÉDULA", "LABOR", "FIRMA"];
    colHeaders.forEach((header, idx) => {
      ws.getCell(row, idx + 1).value = header;
    });
    filaEncabezado(ws, row, 1, TOTAL_COLS, { alto: 22 });
    row++;

    // ── Filas de asistentes (mínimo 30) ─────────────────
    // Las filas sobrantes quedan en blanco a propósito: son renglones para
    // diligenciar a mano en la copia impresa, no datos que «no aplican».
    const rowCount = Math.max(asistentes.length, MIN_ROWS);
    for (let i = 0; i < rowCount; i++) {
      const asistente = asistentes[i];

      // Intentar descifrar firma
      let signatureDataUrl: string | undefined;
      if (asistente) {
        const firmaEncriptada = asistente.fields[asisF.FIRMA] as string | undefined;
        if (firmaEncriptada && AES_SECRET) {
          try {
            const decrypted = decryptAES(firmaEncriptada);
            const parsed = JSON.parse(decrypted);
            signatureDataUrl = parsed.signature;
          } catch { /* firma sin descifrar */ }
        }
      }

      ws.getRow(row).height = signatureDataUrl ? SIGNATURE_ROW_HEIGHT : 22;

      const cedula = asistente ? (asistente.fields[asisF.CEDULA] as string) || "" : "";
      const valores: (string | number)[] = asistente
        ? [
            i + 1,
            valorCelda((asistente.fields[asisF.NOMBRES] as string) || ""),
            valorCelda(cedula),
            valorCelda(cargosVigentes[cedula] || (asistente.fields[asisF.LABOR] as string) || ""),
            "",
          ]
        : [i + 1, "", "", "", ""];

      valores.forEach((valor, idx) => {
        const cell = ws.getCell(row, idx + 1);
        cell.value = valor;
        const centrado = idx === 0 || idx === 2 || idx === 4;
        estiloCelda(cell, i, { horizontal: centrado ? "center" : "left" });
      });

      if (signatureDataUrl) {
        try {
          insertarFirma(workbook, ws, row, signatureDataUrl);
        } catch { /* imagen no disponible */ }
      }

      row++;
    }

    // ── Conferencista ───────────────────────────────────
    row++;
    parEtiquetaValor(
      ws,
      row,
      [1, 1],
      [2, 3],
      "CONFERENCISTA",
      (cf[evtF.NOMBRE_CONFERENCISTA] as string) || ""
    );
    const confFirmaLabelCell = ws.getCell(row, 4);
    confFirmaLabelCell.value = "FIRMA DEL CONFERENCISTA";
    estiloEtiqueta(confFirmaLabelCell);
    // La celda de la firma queda en blanco: lleva la imagen o se firma a mano.
    estiloValor(ws.getCell(row, 5), { horizontal: "center" });

    const firmaConfEncriptada = (cf[evtF.FIRMA_CONFERENCISTA] as string) || "";
    let confSignatureDataUrl: string | undefined;
    if (firmaConfEncriptada && AES_SECRET) {
      try {
        const decrypted = decryptAES(firmaConfEncriptada);
        const parsed = JSON.parse(decrypted);
        confSignatureDataUrl = parsed.signature;
      } catch { /* no descifrar */ }
    }

    if (confSignatureDataUrl) {
      ws.getRow(row).height = SIGNATURE_ROW_HEIGHT;
      try {
        insertarFirma(workbook, ws, row, confSignatureDataUrl);
      } catch { /* imagen no disponible */ }
    } else {
      ws.getRow(row).height = 50;
    }

    // ── Impresión: A4 vertical, membrete en cada hoja ───
    configurarHoja(ws, { orientacion: "portrait", papel: "a4", filasRepetir: filasMembrete() });
    ws.pageSetup.printArea = `A1:E${row}`;

    // 4. Generar buffer y retornar
    const buffer = await workbook.xlsx.writeBuffer();
    const codigoEvento = typeof cf[evtF.CODIGO] === "string" ? (cf[evtF.CODIGO] as string) : "";
    const detalle = codigoEvento || fechaRaw || new Date().toISOString().slice(0, 10);
    const filename = nombreArchivo(FORMATO, "xlsx", detalle);

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error generando Excel de registro de asistencia:", error);
    return NextResponse.json(
      { success: false, message: error instanceof Error ? error.message : "Error al generar el archivo Excel" },
      { status: 500 }
    );
  }
}
