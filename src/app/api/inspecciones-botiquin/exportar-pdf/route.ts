import { NextRequest, NextResponse } from "next/server";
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
  bandaEncabezado,
  bloqueFirmas,
  celdaPdf,
  estiloResultado,
  finTabla,
  opcionesTabla,
  parrafo,
  tablaDatos,
  tituloSeccion,
} from "@/lib/documentos/pdf";

const FORMATO = FORMATOS.INSPECCION_BOTIQUIN;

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

interface DetalleBotiquin {
  id: string;
  botiquinNombre: string;
  elementoNombre: string;
  estadoElemento: string;
  cantidad: string;
  fechaVencimiento: string;
  observaciones: string;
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
  detalles: DetalleBotiquin[];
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

// ══════════════════════════════════════════════════════════
// Generar PDF de inspección de botiquín (PRC-SST-001 v02)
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
      ["Elementos revisados", String(insp.detalles.length)],
    ],
    y
  );
  y += 6;

  // ── Detalle por botiquín ──────────────────────────────
  if (insp.detalles.length === 0) {
    y = parrafo(doc, "No se registraron elementos en esta inspección.", y, { estilo: "italic" });
  } else {
    const detallesPorBotiquin: Record<string, DetalleBotiquin[]> = {};
    insp.detalles.forEach((det) => {
      const botiquin = det.botiquinNombre || "Sin botiquín";
      if (!detallesPorBotiquin[botiquin]) detallesPorBotiquin[botiquin] = [];
      detallesPorBotiquin[botiquin].push(det);
    });

    for (const botiquin of Object.keys(detallesPorBotiquin).sort()) {
      const elementos = detallesPorBotiquin[botiquin];

      // La franja y al menos una fila de la tabla van juntas.
      y = asegurarEspacio(doc, y, 24);
      y = bandaEncabezado(
        doc,
        `${botiquin.toUpperCase()} · ${elementos.length} ${elementos.length === 1 ? "elemento" : "elementos"}`,
        y
      );

      autoTable(doc, {
        ...opcionesTabla(doc),
        startY: y,
        head: [["Elemento", "Estado", "Cantidad", "Vencimiento", "Observaciones"]],
        body: elementos.map((det) => [
          celdaPdf(det.elementoNombre),
          {
            content: celdaPdf(det.estadoElemento),
            styles: { halign: "center", ...estiloResultado(det.estadoElemento === "Malo") },
          },
          { content: celdaPdf(det.cantidad), styles: { halign: "center" } },
          { content: formatearFecha(det.fechaVencimiento, "-"), styles: { halign: "center" } },
          celdaPdf(det.observaciones),
        ]),
        columnStyles: {
          0: { cellWidth: 70 },
          1: { cellWidth: 26 },
          2: { cellWidth: 22 },
          3: { cellWidth: 28 },
        },
      });
      y = finTabla(doc) + 6;
    }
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
// POST /api/inspecciones-botiquin/exportar-pdf
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion } = await request.json();

    const {
      inspBotiquinFields,
      detalleBotiquinFields,
      respBotiquinFields,
      botiquinesFields,
      elementosBotiquinFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspección ───────────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspBotiquinTableId);
    const extraParams: Record<string, string> = {};

    if (idInspeccion) {
      extraParams.filterByFormula = `{${inspBotiquinFields.ID}} = '${idInspeccion}'`;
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
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleBotiquinTableId);
    const detalleFilter = `FIND('${inspRecord.id}', {${detalleBotiquinFields.INSPECCION_LINK}}) > 0`;
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders(), { filterByFormula: detalleFilter });

    // ── 3. Obtener nombres de botiquines ────────────────
    const botiquinIds = detalleRecords
      .map((r) => (r.fields[detalleBotiquinFields.BOTIQUIN_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const botiquinNames: Record<string, string> = {};
    const uniqueBotiquinIds = [...new Set(botiquinIds)];

    for (let i = 0; i < uniqueBotiquinIds.length; i += 10) {
      const batch = uniqueBotiquinIds.slice(i, i + 10);
      const formula = `OR(${batch.map((bid) => `RECORD_ID()='${bid}'`).join(",")})`;
      const bqParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const bqRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.botiquinesTableId)}?${bqParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (bqRes.ok) {
        const bqData: AirtableResponse = await bqRes.json();
        bqData.records.forEach((r) => {
          botiquinNames[r.id] = (r.fields[botiquinesFields.NOMBRE] as string) || (r.fields[botiquinesFields.CODIGO] as string) || "";
        });
      }
    }

    // ── 4. Obtener nombres de elementos ─────────────────
    const elementoIds = detalleRecords
      .map((r) => (r.fields[detalleBotiquinFields.ELEMENTO_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const elementoNames: Record<string, string> = {};
    const uniqueElementoIds = [...new Set(elementoIds)];

    for (let i = 0; i < uniqueElementoIds.length; i += 10) {
      const batch = uniqueElementoIds.slice(i, i + 10);
      const formula = `OR(${batch.map((eid) => `RECORD_ID()='${eid}'`).join(",")})`;
      const elParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const elRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.elementosBotiquinTableId)}?${elParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (elRes.ok) {
        const elData: AirtableResponse = await elRes.json();
        elData.records.forEach((r) => {
          elementoNames[r.id] = (r.fields[elementosBotiquinFields.NOMBRE] as string) || "";
        });
      }
    }

    // ── 5. Mapear detalles ──────────────────────────────
    const detalles: DetalleBotiquin[] = detalleRecords.map((r) => {
      const botiquinLink = (r.fields[detalleBotiquinFields.BOTIQUIN_LINK] as string[])?.[0];
      const elementoLink = (r.fields[detalleBotiquinFields.ELEMENTO_LINK] as string[])?.[0];

      return {
        id: r.id,
        botiquinNombre: botiquinLink ? botiquinNames[botiquinLink] : "",
        elementoNombre: elementoLink ? elementoNames[elementoLink] : "",
        estadoElemento: (r.fields[detalleBotiquinFields.ESTADO_ELEMENTO] as string) || "",
        cantidad: (r.fields[detalleBotiquinFields.CANTIDAD] as string) || "",
        fechaVencimiento: (r.fields[detalleBotiquinFields.FECHA_VENCIMIENTO] as string) || "",
        observaciones: (r.fields[detalleBotiquinFields.OBSERVACIONES] as string) || "",
      };
    });

    // ── 6. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respBotiquinTableId);
    const respFilter = `FIND('${inspRecord.id}', {${respBotiquinFields.INSPECCION_LINK}}) > 0`;
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders(), { filterByFormula: respFilter });

    const responsables: Responsable[] = respRecords.map((r) => ({
      id: r.id,
      tipo: (r.fields[respBotiquinFields.TIPO] as string) || "",
      nombre: (r.fields[respBotiquinFields.NOMBRE] as string) || "",
      cargo: (r.fields[respBotiquinFields.CARGO] as string) || "",
      firmado: (r.fields[respBotiquinFields.FIRMADO] as boolean) || false,
      fechaFirma: (r.fields[respBotiquinFields.FECHA_FIRMA] as string) || "",
    }));

    // ── 7. Construir inspección completa ────────────────
    const inspeccion: InspeccionCompleta = {
      recordId: inspRecord.id,
      idInspeccion: (inspRecord.fields[inspBotiquinFields.ID] as string) || "",
      fecha: (inspRecord.fields[inspBotiquinFields.FECHA] as string) || "",
      inspector: (inspRecord.fields[inspBotiquinFields.INSPECTOR] as string) || "",
      cargoInspector: (inspRecord.fields[inspBotiquinFields.CARGO_INSPECTOR] as string) || "",
      estado: (inspRecord.fields[inspBotiquinFields.ESTADO] as string) || "",
      observaciones: (inspRecord.fields[inspBotiquinFields.OBSERVACIONES] as string) || "",
      detalles,
      responsables,
    };

    // ── 8. Generar PDF ──────────────────────────────────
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
    console.error("Error en POST /api/inspecciones-botiquin/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
