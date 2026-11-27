import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { formatearFecha } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  Y_CONTENIDO,
  aplicarMembreteYPie,
  asegurarEspacio,
  bloqueFirmas,
  celdaPdf,
  estiloResultado,
  finTabla,
  opcionesTabla,
  parrafo,
  tablaDatos,
  tituloSeccion,
} from "@/lib/documentos/pdf";

const FORMATO = FORMATOS.INSPECCION_EXTINTOR;

// ══════════════════════════════════════════════════════════
// AES-256-CBC Decryption para firmas
// ══════════════════════════════════════════════════════════
const AES_SECRET = process.env.AES_SIGNATURE_SECRET || "";

function decryptAES(encryptedStr: string): string | null {
  try {
    if (!encryptedStr || !AES_SECRET) return null;
    const [ivB64, encB64] = encryptedStr.split(":");
    if (!ivB64 || !encB64) return null;

    const key = crypto.createHash("sha256").update(AES_SECRET).digest();
    const iv = Buffer.from(ivB64, "base64");
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);

    let decrypted = decipher.update(encB64, "base64", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  } catch {
    return null;
  }
}

function extractSignatureDataUrl(encryptedFirma: string | undefined): string | null {
  if (!encryptedFirma) return null;
  const decrypted = decryptAES(encryptedFirma);
  if (!decrypted) return null;
  try {
    const firmaData = JSON.parse(decrypted);
    return firmaData.signature || null;
  } catch {
    return null;
  }
}

// ══════════════════════════════════════════════════════════
// Tipos
// ══════════════════════════════════════════════════════════
interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

interface AirtableResponse {
  records: AirtableRecord[];
  offset?: string;
}

interface DetalleExtintor {
  id: string;
  extintorNombre: string;
  presion: string;
  selloGarantia: string;
  manometro: string;
  estadoCilindro: string;
  manija: string;
  boquillaManguera: string;
  anilloSeguridad: string;
  pinSeguridad: string;
  pintura: string;
  tarjetaInspeccion: string;
  observaciones: string;
  // Info snapshot
  claseAgente: string;
  tipoExtintor: string;
  capacidad: string;
  fechaProximaRecarga: string;
}

interface Responsable {
  id: string;
  tipo: string;
  nombre: string;
  cargo: string;
  firmado: boolean;
  fechaFirma: string;
}

interface InspeccionCompleta {
  recordId: string;
  idInspeccion: string;
  fecha: string;
  inspector: string;
  cargoInspector: string;
  estado: string;
  observaciones: string;
  detalles: DetalleExtintor[];
  responsables: Responsable[];
}

// ══════════════════════════════════════════════════════════
// Helpers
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

    const res = await fetch(`${url}?${params.toString()}`, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`Airtable error: ${res.status}`);
    const data: AirtableResponse = await res.json();
    all.push(...data.records);
    offset = data.offset;
  } while (offset);

  return all;
}

/** Valores que el formato resalta como hallazgo. */
function esDesfavorable(valor: string): boolean {
  return ["Malo", "No", "No cumple", "No Cumple", "Vencido"].includes(valor);
}

// ══════════════════════════════════════════════════════════
// Generar PDF de inspección de extintor (PRC-SST-001 v02)
// ══════════════════════════════════════════════════════════
function generarPDFInspeccion(insp: InspeccionCompleta): Buffer {
  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "letter",
    compress: true,
  });

  let y = Y_CONTENIDO;

  // ── Datos de la inspección ────────────────────────────
  y = tablaDatos(
    doc,
    [
      ["Consecutivo", insp.idInspeccion],
      ["Fecha de inspección", formatearFecha(insp.fecha)],
      ["Inspector", insp.inspector],
      ["Cargo", insp.cargoInspector],
      ["Estado", insp.estado],
      ["Extintores revisados", String(insp.detalles.length)],
    ],
    y
  );
  y += 6;

  if (insp.detalles.length === 0) {
    y = parrafo(doc, "No se registraron extintores en esta inspección.", y, { estilo: "italic" });
  } else {
    // ── Criterios de verificación por extintor ──────────
    y = tituloSeccion(doc, "Criterios de verificación", y);

    autoTable(doc, {
      ...opcionesTabla(doc, { tamano: 7 }),
      startY: y,
      head: [[
        "Extintor",
        "Presión",
        "Sello",
        "Manómetro",
        "Cilindro",
        "Manija",
        "Boquilla",
        "Anillo seg.",
        "Pin seg.",
        "Pintura",
        "Tarjeta",
      ]],
      body: insp.detalles.map((det) => [
        celdaPdf(det.extintorNombre),
        ...[
          det.presion,
          det.selloGarantia,
          det.manometro,
          det.estadoCilindro,
          det.manija,
          det.boquillaManguera,
          det.anilloSeguridad,
          det.pinSeguridad,
          det.pintura,
          det.tarjetaInspeccion,
        ].map((valor) => ({
          content: celdaPdf(valor),
          styles: { halign: "center" as const, ...estiloResultado(esDesfavorable(valor)) },
        })),
      ]),
      columnStyles: { 0: { cellWidth: 48 } },
    });
    y = finTabla(doc) + 6;

    // ── Información detallada de cada extintor ──────────
    y = tituloSeccion(doc, "Información detallada de extintores", y);

    autoTable(doc, {
      ...opcionesTabla(doc),
      startY: y,
      head: [["N.º", "Extintor", "Clase / agente", "Tipo", "Capacidad", "Próxima recarga", "Observaciones"]],
      body: insp.detalles.map((det, idx) => [
        { content: String(idx + 1), styles: { halign: "center" } },
        celdaPdf(det.extintorNombre),
        celdaPdf(det.claseAgente),
        celdaPdf(det.tipoExtintor),
        { content: celdaPdf(det.capacidad), styles: { halign: "center" } },
        { content: formatearFecha(det.fechaProximaRecarga, "-"), styles: { halign: "center" } },
        celdaPdf(det.observaciones),
      ]),
      columnStyles: {
        0: { cellWidth: 12 },
        1: { cellWidth: 48 },
        2: { cellWidth: 32 },
        3: { cellWidth: 28 },
        4: { cellWidth: 24 },
        5: { cellWidth: 28 },
      },
    });
    y = finTabla(doc) + 6;
  }

  // ── Observaciones generales ───────────────────────────
  y = tituloSeccion(doc, "Observaciones generales", y);
  y = parrafo(doc, insp.observaciones || "Sin observaciones.", y);
  y += 4;

  // ── Responsables y firmas ─────────────────────────────
  if (insp.responsables.length > 0) {
    y = asegurarEspacio(doc, y, 50);
    y = tituloSeccion(doc, "Responsables y firmas", y);
    y += 2;
    bloqueFirmas(
      doc,
      insp.responsables.map((r) => ({
        rol: r.tipo || "Responsable",
        nombre: r.nombre,
        cargo: r.cargo,
        fecha: r.firmado ? formatearFecha(r.fechaFirma, "") : null,
      })),
      y,
      { porFila: 4 }
    );
  }

  aplicarMembreteYPie(doc, FORMATO);
  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// POST /api/inspecciones-extintor/exportar-pdf
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion } = await request.json();

    const {
      inspExtintorFields,
      detalleExtintorFields,
      infoExtintorFields,
      respExtintorFields,
      extintoresFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspección ───────────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspExtintorTableId);
    const extraParams: Record<string, string> = {};

    if (idInspeccion) {
      extraParams.filterByFormula = `{${inspExtintorFields.ID}} = '${idInspeccion}'`;
    }

    const cabeceraRecords = await fetchAllRecords(url, getSGSSTHeaders(), extraParams);

    if (cabeceraRecords.length === 0) {
      return NextResponse.json(
        { success: false, message: "No hay inspecciones para exportar" },
        { status: 400 }
      );
    }

    const inspRecord = cabeceraRecords[0];

    // ── 2. Obtener detalles ─────────────────────────────
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleExtintorTableId);
    const detalleFilter = `FIND('${inspRecord.id}', {${detalleExtintorFields.INSPECCION_LINK}}) > 0`;
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders(), { filterByFormula: detalleFilter });

    // ── 3. Obtener nombres de extintores ────────────────
    const extintorIds = detalleRecords
      .map((r) => (r.fields[detalleExtintorFields.EXTINTOR_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const extintorNames: Record<string, string> = {};
    const uniqueExtintorIds = [...new Set(extintorIds)];

    for (let i = 0; i < uniqueExtintorIds.length; i += 10) {
      const batch = uniqueExtintorIds.slice(i, i + 10);
      const formula = `OR(${batch.map((eid) => `RECORD_ID()='${eid}'`).join(",")})`;
      const eqParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const eqRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.extintoresTableId)}?${eqParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (eqRes.ok) {
        const eqData: AirtableResponse = await eqRes.json();
        eqData.records.forEach((r) => {
          extintorNames[r.id] = (r.fields[extintoresFields.NOMBRE] as string) || (r.fields[extintoresFields.CODIGO] as string) || "";
        });
      }
    }

    // ── 4. Obtener info snapshots ───────────────────────
    const snapshotIds = detalleRecords
      .map((r) => (r.fields[detalleExtintorFields.INFO_SNAPSHOT_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const snapshotInfo: Record<string, { claseAgente: string; tipoExtintor: string; capacidad: string; fechaProximaRecarga: string }> = {};
    const uniqueSnapshotIds = [...new Set(snapshotIds)];

    for (let i = 0; i < uniqueSnapshotIds.length; i += 10) {
      const batch = uniqueSnapshotIds.slice(i, i + 10);
      const formula = `OR(${batch.map((sid) => `RECORD_ID()='${sid}'`).join(",")})`;
      const snapParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const snapRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.infoExtintorTableId)}?${snapParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (snapRes.ok) {
        const snapData: AirtableResponse = await snapRes.json();
        snapData.records.forEach((r) => {
          snapshotInfo[r.id] = {
            claseAgente: (r.fields[infoExtintorFields.CLASE_AGENTE] as string) || "",
            tipoExtintor: (r.fields[infoExtintorFields.TIPO_EXTINTOR] as string) || "",
            capacidad: (r.fields[infoExtintorFields.CAPACIDAD] as string) || "",
            fechaProximaRecarga: (r.fields[infoExtintorFields.FECHA_PROXIMA_RECARGA] as string) || "",
          };
        });
      }
    }

    // ── 5. Mapear detalles ──────────────────────────────
    const detalles: DetalleExtintor[] = detalleRecords.map((r) => {
      const extintorLink = (r.fields[detalleExtintorFields.EXTINTOR_LINK] as string[])?.[0];
      const snapshotLink = (r.fields[detalleExtintorFields.INFO_SNAPSHOT_LINK] as string[])?.[0];
      const snapshot = snapshotLink ? snapshotInfo[snapshotLink] : undefined;

      return {
        id: r.id,
        extintorNombre: extintorLink ? extintorNames[extintorLink] : "",
        presion: (r.fields[detalleExtintorFields.PRESION] as string) || "",
        selloGarantia: (r.fields[detalleExtintorFields.SELLO_GARANTIA] as string) || "",
        manometro: (r.fields[detalleExtintorFields.MANOMETRO] as string) || "",
        estadoCilindro: (r.fields[detalleExtintorFields.ESTADO_CILINDRO] as string) || "",
        manija: (r.fields[detalleExtintorFields.MANIJA] as string) || "",
        boquillaManguera: (r.fields[detalleExtintorFields.BOQUILLA_MANGUERA] as string) || "",
        anilloSeguridad: (r.fields[detalleExtintorFields.ANILLO_SEGURIDAD] as string) || "",
        pinSeguridad: (r.fields[detalleExtintorFields.PIN_SEGURIDAD] as string) || "",
        pintura: (r.fields[detalleExtintorFields.PINTURA] as string) || "",
        tarjetaInspeccion: (r.fields[detalleExtintorFields.TARJETA_INSPECCION] as string) || "",
        observaciones: (r.fields[detalleExtintorFields.OBSERVACIONES] as string) || "",
        claseAgente: snapshot?.claseAgente || "",
        tipoExtintor: snapshot?.tipoExtintor || "",
        capacidad: snapshot?.capacidad || "",
        fechaProximaRecarga: snapshot?.fechaProximaRecarga || "",
      };
    });

    // ── 6. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respExtintorTableId);
    const respFilter = `FIND('${inspRecord.id}', {${respExtintorFields.INSPECCION_LINK}}) > 0`;
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders(), { filterByFormula: respFilter });

    const responsables: Responsable[] = respRecords.map((r) => ({
      id: r.id,
      tipo: (r.fields[respExtintorFields.TIPO] as string) || "",
      nombre: (r.fields[respExtintorFields.NOMBRE] as string) || "",
      cargo: (r.fields[respExtintorFields.CARGO] as string) || "",
      firmado: (r.fields[respExtintorFields.FIRMADO] as boolean) || false,
      fechaFirma: (r.fields[respExtintorFields.FECHA_FIRMA] as string) || "",
    }));

    // ── 7. Construir inspección completa ────────────────
    const inspeccion: InspeccionCompleta = {
      recordId: inspRecord.id,
      idInspeccion: (inspRecord.fields[inspExtintorFields.ID] as string) || "",
      fecha: (inspRecord.fields[inspExtintorFields.FECHA] as string) || "",
      inspector: (inspRecord.fields[inspExtintorFields.INSPECTOR] as string) || "",
      cargoInspector: (inspRecord.fields[inspExtintorFields.CARGO_INSPECTOR] as string) || "",
      estado: (inspRecord.fields[inspExtintorFields.ESTADO] as string) || "",
      observaciones: (inspRecord.fields[inspExtintorFields.OBSERVACIONES] as string) || "",
      detalles,
      responsables,
    };

    // ── Generar PDF ─────────────────────────────────────
    const pdfBuffer = generarPDFInspeccion(inspeccion);
    const filename = nombreArchivo(FORMATO, "pdf", inspeccion.idInspeccion);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-extintor/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
