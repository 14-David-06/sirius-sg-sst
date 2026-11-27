import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import ExcelJS from "exceljs";
import sharp from "sharp";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import {
  airtableInsumosConfig,
  getInsumosUrl,
  getInsumosHeaders,
} from "@/infrastructure/config/airtableInsumos";
import {
  airtableConfig,
  getAirtableUrl,
  getAirtableHeaders,
} from "@/infrastructure/config/airtable";
import { requireAuth } from "@/lib/authMiddleware";
import { ARGB, SIN_DATO, formatearFecha } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  BORDE,
  EMU_POR_PX,
  FUENTE,
  PIE_IMPRESION,
  aplicarMembrete,
  bandaEncabezado,
  estiloCelda,
  estiloEtiqueta,
  estiloValor,
  filaEncabezado,
  tituloSeccion,
  valorCelda,
  type ZonasMembrete,
} from "@/lib/documentos/excel";

// ══════════════════════════════════════════════════════════
// Tipos
// ══════════════════════════════════════════════════════════
interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableListResponse {
  records: AirtableRecord[];
  offset?: string;
}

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

// ══════════════════════════════════════════════════════════
// Helpers de paginación Airtable
// ══════════════════════════════════════════════════════════
async function fetchAllRecords(
  url: string,
  headers: HeadersInit,
  extraParams: Record<string, string> = {}
): Promise<AirtableRecord[]> {
  const all: AirtableRecord[] = [];
  let offset: string | undefined;

  do {
    const params = new URLSearchParams({
      pageSize: "100",
      returnFieldsByFieldId: "true",
      ...extraParams,
    });
    if (offset) params.set("offset", offset);

    const res = await fetch(`${url}?${params.toString()}`, { headers });
    if (!res.ok) throw new Error(`Airtable error: ${res.status}`);
    const data: AirtableListResponse = await res.json();
    all.push(...data.records);
    offset = data.offset;
  } while (offset);

  return all;
}

async function fetchRecordsByIds(
  url: string,
  headers: HeadersInit,
  ids: string[]
): Promise<Map<string, AirtableRecord>> {
  const map = new Map<string, AirtableRecord>();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const formula = `OR(${batch.map((id) => `RECORD_ID()='${id}'`).join(",")})`;
    const params = new URLSearchParams({
      filterByFormula: formula,
      pageSize: "100",
      returnFieldsByFieldId: "true",
    });
    const res = await fetch(`${url}?${params.toString()}`, { headers });
    if (res.ok) {
      const data: AirtableListResponse = await res.json();
      for (const r of data.records) map.set(r.id, r);
    }
  }
  return map;
}

// ══════════════════════════════════════════════════════════
// Helpers de procesamiento
// ══════════════════════════════════════════════════════════

/**
 * Parsea el campo AI "Referencia Comercial" de Airtable.
 * Airtable lo devuelve como JSON: {"state":"generated","value":"...","isStale":false}
 * Extrae solo el texto limpio de la referencia.
 */
function parseReferenciaComercial(raw: unknown): string {
  if (!raw) return "—";

  const str = typeof raw === "string" ? raw : JSON.stringify(raw);

  try {
    const parsed = typeof raw === "object" ? raw : JSON.parse(str);
    if (parsed && typeof parsed === "object" && "value" in (parsed as Record<string, unknown>)) {
      let value = String((parsed as Record<string, unknown>).value || "");
      value = value.replace(/^Referencia\s+comercial:\s*/i, "").trim();
      return value || "—";
    }
  } catch {
    // No es JSON, usar como texto plano
  }

  return str.trim() || "—";
}

/**
 * Convierte una firma PNG a trazos negros sobre fondo transparente.
 * Maneja múltiples casos:
 * - Firmas con fondo blanco y trazo negro → solo hace el fondo transparente
 * - Firmas con fondo negro y trazo blanco → invierte colores y hace fondo transparente
 * - Firmas con fondo transparente y trazo blanco → invierte trazo a negro
 */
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
    const processed = Buffer.alloc(raw.length);
    const pixels = Buffer.alloc(width * height * 4);

    for (let y = 0; y < height; y++) {
      const filterType = raw[y * stride];
      processed[y * stride] = 0;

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
            const pa = Math.abs(p - a);
            const pb = Math.abs(p - b);
            const pc = Math.abs(p - c);
            const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc) ? b : c;
            val = (val + pr) & 0xff;
            break;
          }
        }

        pixels[y * width * 4 + x] = val;
      }
    }

    // Muestrear las 4 esquinas para determinar el color del fondo
    // (las esquinas siempre son fondo, no trazo)
    const cornerSamples: number[] = [];
    const sampleSize = 10; // pixels a muestrear en cada esquina

    // Esquina superior izquierda
    for (let y = 0; y < sampleSize && y < height; y++) {
      for (let x = 0; x < sampleSize && x < width; x++) {
        const i = (y * width + x) * 4;
        if (pixels[i + 3] > 200) { // Solo pixels opacos
          cornerSamples.push((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
        }
      }
    }
    // Esquina superior derecha
    for (let y = 0; y < sampleSize && y < height; y++) {
      for (let x = Math.max(0, width - sampleSize); x < width; x++) {
        const i = (y * width + x) * 4;
        if (pixels[i + 3] > 200) {
          cornerSamples.push((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
        }
      }
    }
    // Esquina inferior izquierda
    for (let y = Math.max(0, height - sampleSize); y < height; y++) {
      for (let x = 0; x < sampleSize && x < width; x++) {
        const i = (y * width + x) * 4;
        if (pixels[i + 3] > 200) {
          cornerSamples.push((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
        }
      }
    }
    // Esquina inferior derecha
    for (let y = Math.max(0, height - sampleSize); y < height; y++) {
      for (let x = Math.max(0, width - sampleSize); x < width; x++) {
        const i = (y * width + x) * 4;
        if (pixels[i + 3] > 200) {
          cornerSamples.push((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3);
        }
      }
    }

    // Calcular brillo promedio del fondo
    const avgCornerBrightness = cornerSamples.length > 0
      ? cornerSamples.reduce((a, b) => a + b, 0) / cornerSamples.length
      : 128;

    // Si el fondo es oscuro (< 80), la firma tiene fondo negro → invertir
    const hasDarkBackground = avgCornerBrightness < 80;

    if (hasDarkBackground) {
      // Invertir TODOS los colores (el fondo negro se vuelve blanco, el trazo blanco se vuelve negro)
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = 255 - pixels[i];       // R
        pixels[i + 1] = 255 - pixels[i + 1]; // G
        pixels[i + 2] = 255 - pixels[i + 2]; // B
        // Alpha se mantiene
      }
    }

    // Ahora hacer transparente todo lo que sea blanco/casi blanco
    // (esto elimina el fondo, sea originalmente blanco o negro invertido a blanco)
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const brightness = (r + g + b) / 3;
      // Pixel claro → transparente (umbral 230 para cubrir blancos y grises muy claros)
      if (brightness > 230) {
        pixels[i + 3] = 0;
      }
    }

    // Write back
    for (let y = 0; y < height; y++) {
      processed[y * stride] = 0;
      pixels.copy(processed, y * stride + 1, y * width * 4, (y + 1) * width * 4);
    }

    const newCompressed = zlib.deflateSync(processed);

    // CRC32
    const crc32Table: number[] = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crc32Table[n] = c >>> 0;
    }
    const crc32 = (data: Buffer): number => {
      let c = 0xffffffff;
      for (let i = 0; i < data.length; i++) {
        c = (c >>> 8) ^ crc32Table[(c ^ data[i]) & 0xff];
      }
      return (c ^ 0xffffffff) >>> 0;
    };

    const chunks: Buffer[] = [];
    chunks.push(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    const ihdr = Buffer.alloc(25);
    ihdr.writeUInt32BE(13, 0);
    ihdr.write("IHDR", 4);
    ihdr.writeUInt32BE(width, 8);
    ihdr.writeUInt32BE(height, 12);
    ihdr[16] = 8;
    ihdr[17] = 6; // RGBA
    ihdr[18] = 0;
    ihdr[19] = 0;
    ihdr[20] = 0;
    ihdr.writeUInt32BE(crc32(ihdr.slice(4, 21)), 21);
    chunks.push(ihdr);

    const idatHeader = Buffer.alloc(8);
    idatHeader.writeUInt32BE(newCompressed.length, 0);
    idatHeader.write("IDAT", 4);
    const idatCrcData = Buffer.concat([Buffer.from("IDAT"), newCompressed]);
    const idatCrc = Buffer.alloc(4);
    idatCrc.writeUInt32BE(crc32(idatCrcData), 0);
    chunks.push(idatHeader, newCompressed, idatCrc);

    chunks.push(Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]));

    return Buffer.concat(chunks).toString("base64");
  } catch (err) {
    console.error("Error converting signature colors:", err);
    return base64Data;
  }
}

const TOTAL_COLS = 5; // EPP, CANTIDAD, REFERENCIA, FECHA, FIRMA

// ══════════════════════════════════════════════════════════
// Helper: Descarga una evidencia y devuelve sus dimensiones
//
// sharp.rotate() aplica la orientación EXIF del celular; sin esto las
// fotos verticales entran acostadas. Las dimensiones se usan para
// dibujarlas sin deformar.
// ══════════════════════════════════════════════════════════
interface Evidencia {
  base64: string;
  ancho: number;
  alto: number;
}

async function fetchEvidencia(url: string): Promise<Evidencia | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const original = Buffer.from(await res.arrayBuffer());
    const { data, info } = await sharp(original)
      .rotate()
      .resize(700, 700, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return {
      base64: data.toString("base64"),
      ancho: info.width,
      alto: info.height,
    };
  } catch {
    return null;
  }
}

// ══════════════════════════════════════════════════════════
// GET /api/entregas-epp/exportar
//
// Genera archivo Excel (.xlsx) con el formato FT-SST-029
// Incluye firma descifrada como imagen PNG transparente
// ══════════════════════════════════════════════════════════
export async function GET(req: NextRequest) {
  // Verificar autenticación
  const authResult = await requireAuth(req);
  if (!authResult.authenticated) return authResult.response;

  try {
    const sgHeaders = getSGSSTHeaders();
    const insHeaders = getInsumosHeaders();
    const authHeaders = getAirtableHeaders();

    const {
      entregasTableId,
      entregasFields,
      detalleTableId,
      detalleFields,
      tokensTableId,
      tokensFields,
    } = airtableSGSSTConfig;

    const { insumoTableId, insumoFields, categoriaTableId, categoriaFields } = airtableInsumosConfig;
    const { personalTableId, personalFields } = airtableConfig;

    // ── Optional filters ────────────────────────────────
    const mes = req.nextUrl.searchParams.get("mes");
    const tipo = req.nextUrl.searchParams.get("tipo"); // "epp" | "dotacion"
    const idEmpleadoFilter = req.nextUrl.searchParams.get("idEmpleado");
    const entregasExtraParams: Record<string, string> = {
      [`sort[0][field]`]: entregasFields.FECHA_ENTREGA,
      [`sort[0][direction]`]: "desc",
    };

    const condiciones: string[] = [];
    if (mes && /^\d{4}-\d{2}$/.test(mes)) {
      const [year, month] = mes.split("-").map(Number);
      condiciones.push(
        `YEAR({${entregasFields.FECHA_ENTREGA}})=${year}`,
        `MONTH({${entregasFields.FECHA_ENTREGA}})=${month}`
      );
    }
    if (idEmpleadoFilter) {
      condiciones.push(
        `{${entregasFields.ID_EMPLEADO_CORE}}='${idEmpleadoFilter.replace(/'/g, "\\'")}'`
      );
    }
    if (condiciones.length > 0) {
      entregasExtraParams.filterByFormula = `AND(${condiciones.join(",")})`;
    }

    // ── 1. Fetch all data in parallel ───────────────────
    const [allEntregas, allInsumos, allPersonal, allCategorias] = await Promise.all([
      fetchAllRecords(getSGSSTUrl(entregasTableId), sgHeaders, entregasExtraParams),
      fetchAllRecords(getInsumosUrl(insumoTableId), insHeaders),
      fetchAllRecords(getAirtableUrl(personalTableId), authHeaders),
      tipo
        ? fetchAllRecords(getInsumosUrl(categoriaTableId), insHeaders)
        : Promise.resolve([]),
    ]);

    if (allEntregas.length === 0) {
      return NextResponse.json(
        { success: false, message: mes ? `No hay entregas para el mes ${mes}` : "No hay entregas registradas" },
        { status: 404 }
      );
    }

    // ── 2. Build lookup maps ────────────────────────────

    // Map de categoría recordId → tipo ("EPP", "Dotación", etc.)
    const categoryTipoMap = new Map<string, string>();
    for (const cat of allCategorias) {
      const tipoVal = (cat.fields[categoriaFields.TIPO] as string) || "";
      categoryTipoMap.set(cat.id, tipoVal);
    }

    const insumoMap = new Map<
      string,
      { nombre: string; referencia: string; codigo: string; categoriaIds: string[] }
    >();
    for (const r of allInsumos) {
      const f = r.fields;
      const codigo = (f[insumoFields.CODIGO] as string) || "";
      insumoMap.set(codigo, {
        nombre: (f[insumoFields.NOMBRE] as string) || codigo,
        referencia: parseReferenciaComercial(f[insumoFields.REFERENCIA_COMERCIAL]),
        codigo,
        categoriaIds: (f[insumoFields.CATEGORIA] as string[]) || [],
      });
    }

    // Set de códigos de insumo que coinciden con el tipo solicitado
    const normalize = (s: string) =>
      s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const tipoFilterCodes = new Set<string>();
    if (tipo) {
      const targetNorm = normalize(tipo);
      for (const [codigo, info] of insumoMap) {
        const matchesTipo = info.categoriaIds.some((catId) => {
          const catTipo = categoryTipoMap.get(catId) || "";
          return normalize(catTipo) === targetNorm;
        });
        if (matchesTipo) tipoFilterCodes.add(codigo);
      }
    }

    const personalMap = new Map<
      string,
      { nombre: string; documento: string }
    >();
    for (const r of allPersonal) {
      const f = r.fields;
      const idEmp = (f[personalFields.ID_EMPLEADO] as string) || "";
      personalMap.set(idEmp, {
        nombre: (f[personalFields.NOMBRE_COMPLETO] as string) || idEmp,
        documento: (f[personalFields.NUMERO_DOCUMENTO] as string) || "",
      });
    }

    // ── 3. Collect linked IDs ───────────────────────────
    const detalleIds = new Set<string>();
    const tokenIds = new Set<string>();

    for (const ent of allEntregas) {
      const dLinks = ent.fields[entregasFields.DETALLE_LINK] as string[] | undefined;
      const tLinks = ent.fields[entregasFields.TOKENS_LINK] as string[] | undefined;
      dLinks?.forEach((id) => detalleIds.add(id));
      tLinks?.forEach((id) => tokenIds.add(id));
    }

    // ── 4. Fetch detalles and tokens ────────────────────
    const [detalleMap, tokenMap] = await Promise.all([
      fetchRecordsByIds(getSGSSTUrl(detalleTableId), sgHeaders, Array.from(detalleIds)),
      fetchRecordsByIds(getSGSSTUrl(tokensTableId), sgHeaders, Array.from(tokenIds)),
    ]);

    // ── 5. Group entregas by employee ───────────────────
    interface EntregaRow {
      eppNombre: string;
      cantidad: number;
      referencia: string;
      fechaEntrega: string;
      motivo: string;
      estado: string;
      signatureDataUrl?: string;
    }

    interface EmpleadoGroup {
      nombre: string;
      documento: string;
      idEmpleado: string;
      rows: EntregaRow[];
      fotoUrls: string[];  // URLs de evidencia fotográfica de la última entrega
    }

    const empleadoGroups = new Map<string, EmpleadoGroup>();

    for (const ent of allEntregas) {
      const f = ent.fields;
      const idEmp = (f[entregasFields.ID_EMPLEADO_CORE] as string) || "Desconocido";
      const fechaEntrega = (f[entregasFields.FECHA_ENTREGA] as string) || "";
      const motivo = (f[entregasFields.MOTIVO] as string) || "";
      const estado = (f[entregasFields.ESTADO] as string) || "";

      const empInfo = personalMap.get(idEmp) || {
        nombre: idEmp,
        documento: "",
      };

      if (!empleadoGroups.has(idEmp)) {
        empleadoGroups.set(idEmp, {
          nombre: empInfo.nombre,
          documento: empInfo.documento,
          idEmpleado: idEmp,
          rows: [],
          fotoUrls: [],
        });
      }
      const group = empleadoGroups.get(idEmp)!;

      // Decrypt signature if available
      let signatureDataUrl: string | undefined;
      const tLinks = (f[entregasFields.TOKENS_LINK] as string[]) || [];
      for (const tId of tLinks) {
        const tokRec = tokenMap.get(tId);
        if (!tokRec) continue;
        const tokFields = tokRec.fields;
        const hashFirma = (tokFields[tokensFields.HASH_FIRMA] as string) || "";
        const tokEstado = (tokFields[tokensFields.ESTADO] as string) || "";

        if (hashFirma && tokEstado === "Usado") {
          try {
            const decrypted = decryptAES(hashFirma);
            const parsed = JSON.parse(decrypted);
            signatureDataUrl = parsed.signature;
          } catch (err) {
            console.error("Error decrypting signature for export:", err);
          }
          break;
        }
      }

      // Get detalles for this entrega — la firma va en TODAS las filas
      // Registrar conteo antes para detectar si esta entrega aporta filas al filtro actual
      const rowCountBefore = group.rows.length;
      const dLinks = (f[entregasFields.DETALLE_LINK] as string[]) || [];
      if (dLinks.length === 0) {
        group.rows.push({
          eppNombre: "—",
          cantidad: 0,
          referencia: "—",
          fechaEntrega,
          motivo,
          estado,
          signatureDataUrl,
        });
      } else {
        for (const dId of dLinks) {
          const detRec = detalleMap.get(dId);
          if (!detRec) continue;
          const df = detRec.fields;
          const codigoInsumo = (df[detalleFields.CODIGO_INSUMO] as string) || "";

          // Filtrar por tipo de insumo (EPP / Dotación)
          if (tipo && tipoFilterCodes.size > 0 && !tipoFilterCodes.has(codigoInsumo)) continue;

          const insumoInfo = insumoMap.get(codigoInsumo);

          group.rows.push({
            eppNombre: insumoInfo?.nombre || codigoInsumo || "—",
            cantidad: (df[detalleFields.CANTIDAD] as number) || 0,
            referencia: insumoInfo?.referencia || "—",
            fechaEntrega,
            motivo,
            estado,
            signatureDataUrl, // Firma en TODAS las filas del detalle
          });
        }
      }

      // Fotos: solo de la entrega más reciente que aporte filas al filtro de tipo actual.
      // Esto evita que fotos de Dotación aparezcan en el reporte de EPP y viceversa.
      if (group.rows.length > rowCountBefore && group.fotoUrls.length === 0) {
        const fotoField = f[entregasFields.FOTO_EVIDENCIA_URL];
        if (Array.isArray(fotoField) && fotoField.length > 0) {
          const urls = (fotoField as { url: string }[]).map((a) => a.url).filter(Boolean);
          if (urls.length > 0) group.fotoUrls.push(...urls);
        }
      }
    }

    // ── 6. Create Excel Workbook ────────────────────────
    // Eliminar grupos de empleados sin filas después del filtrado
    if (tipo) {
      for (const [key, group] of empleadoGroups) {
        if (group.rows.length === 0) empleadoGroups.delete(key);
      }
    }

    if (empleadoGroups.size === 0) {
      const tipoLabel = tipo === "dotacion" ? "Dotación" : "EPP";
      return NextResponse.json(
        { success: false, message: `No hay entregas de ${tipoLabel} para el período seleccionado` },
        { status: 404 }
      );
    }

    const FORMATO = tipo === "dotacion" ? FORMATOS.ENTREGA_DOTACION : FORMATOS.ENTREGA_EPP;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Sirius SG-SST";
    workbook.created = new Date();

    const sheetName = tipo === "dotacion" ? "Entregas Dotación" : "Entregas EPP";
    const ws = workbook.addWorksheet(sheetName, {
      properties: { defaultColWidth: 16 },
      // A4 vertical, un acta por página. fitToHeight 0 deja que los saltos
      // de página manuales manden sobre el alto. ESCALA_IMPRESION se midió con
      // estos márgenes: si cambian, hay que volver a medirla.
      pageSetup: {
        paperSize: 9, // A4
        orientation: "portrait",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        margins: {
          left: 0.25, // 18 pt
          right: 0.25, // 18 pt
          top: 0.28, // 20 pt
          bottom: 0.33, // 24 pt
          header: 0.2,
          footer: 0.2,
        },
      },
      // Pie de la plantilla V02: numeración y leyenda de documento controlado
      headerFooter: { oddFooter: PIE_IMPRESION, evenFooter: PIE_IMPRESION },
      views: [{ showGridLines: false }],
    });

    // 5 columnas: EPP, CANTIDAD, REFERENCIA, FECHA, FIRMA
    ws.columns = [
      { width: 30 }, // A - EPP ENTREGADO
      { width: 11 }, // B - CANTIDAD
      { width: 20 }, // C - REFERENCIA
      { width: 15 }, // D - FECHA DE ENTREGA
      { width: 38 }, // E - FIRMA
    ];

    // Membrete: logo en A, título en B:C, código/versión/fecha en D:E
    const ZONAS_MEMBRETE: ZonasMembrete = { logo: [1, 1], titulo: [2, 3], datos: [4, 5] };

    // Ancho en píxeles de cada columna (ExcelJS ancla las imágenes por
    // fracción de columna, así que se necesita para centrarlas).
    const anchoPx = (unidades: number) => Math.round(unidades * 7 + 5);
    const COLS_PX = [30, 11, 20, 15, 38].map(anchoPx);
    const COL_E_PX = COLS_PX[4];
    const TOTAL_PX = COLS_PX.reduce((t, w) => t + w, 0);

    // ExcelJS calcula la fracción de columna con una unidad propia que no
    // corresponde a píxeles reales, así que las imágenes se anclan con
    // desplazamientos nativos en EMU (1 px = 9525 EMU), que es lo que lee Excel.

    /**
     * Traduce un desplazamiento absoluto en píxeles (desde el borde izquierdo
     * de la hoja) al ancla nativa: columna + desplazamiento en EMU.
     */
    const anclaNativa = (px: number): { nativeCol: number; nativeColOff: number } => {
      let restante = Math.max(0, px);
      for (let i = 0; i < COLS_PX.length; i++) {
        if (restante < COLS_PX[i]) {
          return { nativeCol: i, nativeColOff: Math.round(restante * EMU_POR_PX) };
        }
        restante -= COLS_PX[i];
      }
      return { nativeCol: COLS_PX.length - 1, nativeColOff: 0 };
    };

    let currentRow = 1;

    const FONDO_FILA_PAR: ExcelJS.Fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: ARGB.AZUL_FILA_PAR },
    };
    const FONDO_BLANCO: ExcelJS.Fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: ARGB.BLANCO },
    };

    /** Fila de texto a todo lo ancho del acta (textos de ley). */
    const filaTexto = (
      texto: string,
      alto: number,
      opts: { tamano?: number; negrita?: boolean; subrayado?: boolean; fondo?: ExcelJS.Fill; sangria?: number } = {}
    ) => {
      ws.mergeCells(currentRow, 1, currentRow, TOTAL_COLS);
      const cell = ws.getCell(currentRow, 1);
      cell.value = texto;
      cell.font = {
        name: FUENTE,
        size: opts.tamano ?? 9,
        bold: opts.negrita,
        underline: opts.subrayado,
        color: { argb: ARGB.NAVY },
      };
      cell.alignment = { vertical: "middle", wrapText: true, indent: opts.sangria ?? 1 };
      for (let c = 1; c <= TOTAL_COLS; c++) {
        const mc = ws.getCell(currentRow, c);
        mc.border = BORDE;
        if (opts.fondo) mc.fill = opts.fondo;
      }
      ws.getRow(currentRow).height = alto;
      currentRow++;
    };

    const SIGNATURE_ROW_HEIGHT = 70;
    // Filas donde arranca cada acta — se usan para los saltos de página
    const iniciosDeActa: number[] = [];

    // Alto útil de una hoja A4 vertical, en puntos y antes de la escala de
    // "ajustar a 1 página de ancho". La escala se midió imprimiendo el
    // archivo con Excel: las 5 columnas entran al ~96 %.
    const ESCALA_IMPRESION = 0.96;
    const ALTO_UTIL_A4 = Math.floor((842 - 20 - 24) / ESCALA_IMPRESION) - 20;
    const ALTO_CIERRE_ACTA = 24 + 8; // motivo + respiro
    const ALTO_MAX_GALERIA = 240;

    const sumarAltoDeFilas = (desde: number, hasta: number): number => {
      let total = 0;
      for (let r = desde; r <= hasta; r++) total += ws.getRow(r).height ?? 15;
      return total;
    };

    for (const [, group] of empleadoGroups) {
      const inicioActa = currentRow;
      iniciosDeActa.push(inicioActa);

      // ═══════════════════════════════════════════════════
      // MEMBRETE PRC-SST-001 — uno por acta, porque cada acta es una hoja
      // ═══════════════════════════════════════════════════
      currentRow = aplicarMembrete(workbook, ws, FORMATO, ZONAS_MEMBRETE, { fila: currentRow });

      // Trabajador y documento
      const etiquetaNombre = ws.getCell(currentRow, 1);
      etiquetaNombre.value = "TRABAJADOR";
      estiloEtiqueta(etiquetaNombre);
      ws.mergeCells(currentRow, 2, currentRow, 3);
      ws.getCell(currentRow, 2).value = valorCelda(group.nombre);
      estiloValor(ws.getCell(currentRow, 2));
      estiloValor(ws.getCell(currentRow, 3));
      const etiquetaDoc = ws.getCell(currentRow, 4);
      etiquetaDoc.value = "C.C.";
      estiloEtiqueta(etiquetaDoc);
      ws.getCell(currentRow, 5).value = valorCelda(group.documento);
      estiloValor(ws.getCell(currentRow, 5));
      ws.getRow(currentRow).height = 24;
      currentRow++;

      // ═══════════════════════════════════════════════════
      // DOTACIÓN: Textos normativos (antes de la tabla)
      // ═══════════════════════════════════════════════════
      if (tipo === "dotacion") {
        tituloSeccion(ws, currentRow, 1, TOTAL_COLS, "ACTA DE ENTREGA DE DOTACIÓN");
        ws.getCell(currentRow, 1).alignment = { vertical: "bottom", horizontal: "center" };
        ws.getRow(currentRow).height = 28;
        currentRow++;

        // Referencia con fecha de corte
        const fechaCorte = formatearFecha(group.rows[0]?.fechaEntrega, "");
        filaTexto(
          fechaCorte
            ? `Ref. Entrega de Dotación con Corte ${fechaCorte}.`
            : "Ref. Entrega de Dotación.",
          20,
          { tamano: 10, negrita: true, subrayado: true }
        );

        // Texto introductorio
        filaTexto(
          "Por medio de la presente se hace entrega de los siguientes Elementos de Dotación Personal.",
          22,
          { tamano: 10 }
        );
      }

      // ═══════════════════════════════════════════════════
      // ENCABEZADO DE LA TABLA — blanco sobre Azul Sirius
      // ═══════════════════════════════════════════════════
      const colHeaders = [
        tipo === "dotacion" ? "DOTACIÓN ENTREGADA" : "EPP ENTREGADO",
        "CANTIDAD",
        "REFERENCIA COMERCIAL",
        "FECHA DE ENTREGA",
        "FIRMA DEL TRABAJADOR",
      ];
      colHeaders.forEach((header, idx) => {
        ws.getCell(currentRow, idx + 1).value = header;
      });
      filaEncabezado(ws, currentRow, 1, TOTAL_COLS, { alto: 30 });
      currentRow++;

      // ═══════════════════════════════════════════════════
      // FILAS — Navy sobre blanco / #F0F4F9 alternos
      // ═══════════════════════════════════════════════════
      let rowIndex = 0;
      for (const row of group.rows) {
        const dataRow = currentRow;

        // Altura: grande para firma, normal para sin firma
        ws.getRow(dataRow).height = row.signatureDataUrl ? SIGNATURE_ROW_HEIGHT : 28;

        // A: EPP name
        const eppCell = ws.getCell(dataRow, 1);
        eppCell.value = valorCelda(row.eppNombre);
        estiloCelda(eppCell, rowIndex);
        eppCell.alignment = { ...eppCell.alignment, indent: 1 };

        // B: Cantidad
        const cantCell = ws.getCell(dataRow, 2);
        cantCell.value = row.cantidad;
        estiloCelda(cantCell, rowIndex, { negrita: true, horizontal: "center", tamano: 11 });

        // C: Referencia
        const refCell = ws.getCell(dataRow, 3);
        refCell.value = valorCelda(row.referencia);
        estiloCelda(refCell, rowIndex, { horizontal: "center", tamano: 9 });

        // D: Fecha (DD/MM/AAAA)
        const fechaCell = ws.getCell(dataRow, 4);
        fechaCell.value = formatearFecha(row.fechaEntrega);
        estiloCelda(fechaCell, rowIndex, { horizontal: "center" });

        // E: Firma — imagen PNG transparente en TODAS las filas
        const firmaCell = ws.getCell(dataRow, 5);
        estiloCelda(firmaCell, rowIndex, { horizontal: "center" });

        if (row.signatureDataUrl) {
          try {
            const matches = row.signatureDataUrl.match(
              /^data:image\/(png|jpeg|jpg|gif);base64,(.+)$/
            );
            if (matches) {
              const extension = matches[1] === "jpg" ? "jpeg" : matches[1];
              let base64Data = matches[2];

              // Para firmas antiguas con trazo blanco → invertir a negro + transparente
              if (extension === "png") {
                base64Data = convertSignatureToBlackTransparent(base64Data);
              }

              const imageId = workbook.addImage({
                base64: base64Data,
                extension: extension as "png" | "jpeg" | "gif",
              });

              // Firma centrada en la celda FIRMA, con un margen a cada lado
              const firmaW = COL_E_PX - 20;
              const firmaH = Math.round((SIGNATURE_ROW_HEIGHT - 12) * (4 / 3));
              ws.addImage(imageId, {
                tl: {
                  nativeCol: 4,
                  nativeColOff: 10 * EMU_POR_PX,
                  nativeRow: dataRow - 1,
                  nativeRowOff: 6 * EMU_POR_PX,
                } as unknown as ExcelJS.Anchor,
                ext: { width: firmaW, height: firmaH },
                editAs: "oneCell",
              });
            }
          } catch (err) {
            console.error("Error adding signature image:", err);
          }
        } else if (row.estado === "Pendiente") {
          firmaCell.value = "Pendiente";
          firmaCell.font = {
            name: FUENTE,
            size: 9,
            italic: true,
            color: { argb: ARGB.GRIS_AUXILIAR },
          };
        } else {
          firmaCell.value = SIN_DATO;
        }

        currentRow++;
        rowIndex++;
      }

      // ═══════════════════════════════════════════════════
      // DOTACIÓN: Textos normativos (después de la tabla)
      // ═══════════════════════════════════════════════════
      if (tipo === "dotacion") {
        // Espacio
        ws.getRow(currentRow).height = 6;
        currentRow++;

        filaTexto(
          "Certifico que recibo a satisfacción los elementos de dotación Personal nombrados anteriormente en buen estado, y haber sido informado de los trabajos y zonas en los que deberá utilizar dicha dotación, así como haber recibido instrucciones para su correcto uso y aceptando los siguientes compromisos.",
          44,
          { fondo: FONDO_FILA_PAR }
        );
        filaTexto(
          "a) Mantenerlos en buen estado y hacer buen uso de ellos, durante el tiempo de vida útil.",
          22,
          { sangria: 2 }
        );
        filaTexto(
          "b) Utilizar esta dotación durante la jornada de trabajo en las áreas cuya obligatoriedad de uso se encuentra establecido.",
          22,
          { sangria: 2 }
        );

        // Espacio antes de nota legal
        ws.getRow(currentRow).height = 6;
        currentRow++;

        // Nota legal — Ley 11/84 Art. 230
        filaTexto(
          "De acuerdo a lo estipulado en la ley 11/84. Art. 230 establece el deber de todo empleador de suministrar cada cuatro meses, en forma gratuita una dotación (un par de zapatos y un vestido de labor) cuando tenga a su cargo uno o más trabajadores permanentes, cuya remuneración mensual sea hasta dos veces el salario mínimo más alto vigente, y que haya cumplido más de tres meses al servicio de este.",
          42,
          { tamano: 8, negrita: true, fondo: FONDO_FILA_PAR }
        );
      }

      // ═══════════════════════════════════════════════════
      // FOTOS DE EVIDENCIA — fila dedicada con imágenes
      // ═══════════════════════════════════════════════════
      // La galería toma el alto que quede libre en la hoja: así el acta
      // completa cabe en su página y las fotos se ven lo más grandes posible.
      // `altoUsado` ya incluye el membrete (3 filas de 18 pt + 8 pt de aire);
      // los 22 pt restados son la banda de la galería.
      const altoUsado = sumarAltoDeFilas(inicioActa, currentRow - 1);
      const altoGaleria = Math.min(
        ALTO_MAX_GALERIA,
        ALTO_UTIL_A4 - altoUsado - ALTO_CIERRE_ACTA - 22
      );

      if (group.fotoUrls.length > 0 && altoGaleria >= 70) {
        const FOTO_ROW_HEIGHT = altoGaleria;
        const FOTO_ALTO_PX = Math.round((FOTO_ROW_HEIGHT - 20) * (4 / 3));

        bandaEncabezado(
          ws,
          currentRow,
          1,
          TOTAL_COLS,
          `Evidencias fotográficas (${Math.min(group.fotoUrls.length, 3)})`,
          { alto: 22 }
        );
        currentRow++;

        // Fila con las fotos — fusionar todas las columnas para aprovechar el ancho completo
        const fotoDataRow = currentRow;
        ws.mergeCells(fotoDataRow, 1, fotoDataRow, TOTAL_COLS);
        ws.getRow(fotoDataRow).height = FOTO_ROW_HEIGHT;
        for (let c = 1; c <= TOTAL_COLS; c++) {
          const mc = ws.getCell(fotoDataRow, c);
          mc.fill = FONDO_BLANCO;
          mc.border = BORDE;
        }

        // Máximo 3 evidencias, a la misma altura y sin deformar
        const evidencias = (
          await Promise.all(
            group.fotoUrls.slice(0, 3).map((url) => fetchEvidencia(url))
          )
        ).filter((e): e is Evidencia => e !== null);

        // Reparto horizontal con espacios iguales dentro del ancho de la hoja
        const anchos = evidencias.map((e) =>
          Math.round(FOTO_ALTO_PX * (e.ancho / e.alto))
        );
        const sumaAnchos = anchos.reduce((t, w) => t + w, 0);
        const hueco = Math.max(8, (TOTAL_PX - sumaAnchos) / (evidencias.length + 1));

        let xPx = hueco;
        for (let i = 0; i < evidencias.length; i++) {
          const imgId = workbook.addImage({
            base64: evidencias[i].base64,
            extension: "jpeg",
          });

          ws.addImage(imgId, {
            tl: {
              ...anclaNativa(xPx),
              nativeRow: fotoDataRow - 1,
              nativeRowOff: 8 * EMU_POR_PX,
            } as unknown as ExcelJS.Anchor,
            ext: { width: anchos[i], height: FOTO_ALTO_PX },
            editAs: "oneCell",
          });

          xPx += anchos[i] + hueco;
        }

        currentRow++;
      }

      // ═══════════════════════════════════════════════════
      // CIERRE — motivo de entrega
      // ═══════════════════════════════════════════════════
      const motivos = [...new Set(group.rows.map((r) => r.motivo).filter(Boolean))];
      const etiquetaMotivo = ws.getCell(currentRow, 1);
      etiquetaMotivo.value = "MOTIVO DE ENTREGA";
      estiloEtiqueta(etiquetaMotivo, { tamano: 9 });
      ws.mergeCells(currentRow, 2, currentRow, TOTAL_COLS);
      ws.getCell(currentRow, 2).value = valorCelda(motivos.join(", "));
      for (let c = 2; c <= TOTAL_COLS; c++) estiloValor(ws.getCell(currentRow, c), { tamano: 9 });
      ws.getRow(currentRow).height = 24;
      currentRow++;

      // Fila de respiro al pie del acta (dentro de su propia página)
      ws.getRow(currentRow).height = 8;
      currentRow++;
    }

    // ── 7. Una página por trabajador ────────────────────
    // El salto va en la última fila del acta anterior, de modo que la
    // siguiente arranque en una hoja nueva.
    for (const inicio of iniciosDeActa.slice(1)) {
      ws.getRow(inicio - 1).addPageBreak();
    }
    ws.pageSetup.printArea = `A1:E${currentRow - 1}`;

    // ── 8. Generate buffer ──────────────────────────────
    const buffer = await workbook.xlsx.writeBuffer();

    // ── 9. Return as downloadable file ──────────────────
    // PRC-SST-001 §7.5: CÓDIGO_NOMBRE-CORTO_Vxx + lo que identifica la descarga
    const empleado = idEmpleadoFilter
      ? personalMap.get(idEmpleadoFilter)?.nombre || idEmpleadoFilter
      : "";
    const filename = nombreArchivo(
      FORMATO,
      "xlsx",
      [empleado, mes || "Historico"].filter(Boolean).join("_")
    );

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error generating Excel export:", error);
    return NextResponse.json(
      {
        success: false,
        message:
          error instanceof Error ? error.message : "Error al generar el archivo Excel",
      },
      { status: 500 }
    );
  }
}
