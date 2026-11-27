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

const FORMATO = FORMATOS.INSPECCION_CAMILLA;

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

interface DetalleCamilla {
  id: string;
  camillaNombre: string;
  elementoNombre: string;
  estadoElemento: string;
  cantidad: string;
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
  detalles: DetalleCamilla[];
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
// Generar PDF de inspección de camilla (PRC-SST-001 v02)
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

  // ── Detalle por camilla ──────────────────────────────
  if (insp.detalles.length === 0) {
    y = parrafo(doc, "No se registraron elementos en esta inspección.", y, { estilo: "italic" });
  } else {
    const detallesPorCamilla: Record<string, DetalleCamilla[]> = {};
    insp.detalles.forEach((det) => {
      const camilla = det.camillaNombre || "Sin camilla";
      if (!detallesPorCamilla[camilla]) detallesPorCamilla[camilla] = [];
      detallesPorCamilla[camilla].push(det);
    });

    for (const camilla of Object.keys(detallesPorCamilla).sort()) {
      const elementos = detallesPorCamilla[camilla];

      // La franja y al menos una fila de la tabla van juntas.
      y = asegurarEspacio(doc, y, 24);
      y = bandaEncabezado(
        doc,
        `${camilla.toUpperCase()} · ${elementos.length} ${elementos.length === 1 ? "elemento" : "elementos"}`,
        y
      );

      autoTable(doc, {
        ...opcionesTabla(doc),
        startY: y,
        head: [["Elemento", "Estado", "Cantidad", "Observaciones"]],
        body: elementos.map((det) => [
          celdaPdf(det.elementoNombre),
          {
            content: celdaPdf(det.estadoElemento),
            styles: { halign: "center", ...estiloResultado(det.estadoElemento === "Malo") },
          },
          { content: celdaPdf(det.cantidad), styles: { halign: "center" } },
          celdaPdf(det.observaciones),
        ]),
        columnStyles: {
          0: { cellWidth: 70 },
          1: { cellWidth: 26 },
          2: { cellWidth: 22 },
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
// POST /api/inspecciones-camilla/exportar-pdf
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion } = await request.json();

    const {
      inspCamillaFields,
      detalleCamillaFields,
      respCamillaFields,
      camillasFields,
      elementosCamillaFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspección ───────────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspCamillaTableId);
    const extraParams: Record<string, string> = {};

    if (idInspeccion) {
      extraParams.filterByFormula = `{${inspCamillaFields.ID}} = '${idInspeccion}'`;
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
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleCamillaTableId);
    const detalleFilter = `FIND('${inspRecord.id}', {${detalleCamillaFields.INSPECCION_LINK}}) > 0`;
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders(), { filterByFormula: detalleFilter });

    // ── 3. Obtener nombres de camillas ──────────────────
    const camillaIds = detalleRecords
      .map((r) => (r.fields[detalleCamillaFields.CAMILLA_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const camillaNames: Record<string, string> = {};
    const uniqueCamillaIds = [...new Set(camillaIds)];

    for (let i = 0; i < uniqueCamillaIds.length; i += 10) {
      const batch = uniqueCamillaIds.slice(i, i + 10);
      const formula = `OR(${batch.map((cid) => `RECORD_ID()='${cid}'`).join(",")})`;
      const cmParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const cmRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.camillasTableId)}?${cmParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (cmRes.ok) {
        const cmData: AirtableResponse = await cmRes.json();
        cmData.records.forEach((r) => {
          camillaNames[r.id] = (r.fields[camillasFields.NOMBRE] as string) || (r.fields[camillasFields.CODIGO] as string) || "";
        });
      }
    }

    // ── 4. Obtener nombres de elementos ─────────────────
    const elementoIds = detalleRecords
      .map((r) => (r.fields[detalleCamillaFields.ELEMENTO_LINK] as string[])?.[0])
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
        `${getSGSSTUrl(airtableSGSSTConfig.elementosCamillaTableId)}?${elParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (elRes.ok) {
        const elData: AirtableResponse = await elRes.json();
        elData.records.forEach((r) => {
          elementoNames[r.id] = (r.fields[elementosCamillaFields.NOMBRE] as string) || "";
        });
      }
    }

    // ── 5. Mapear detalles ──────────────────────────────
    const detalles: DetalleCamilla[] = detalleRecords.map((r) => {
      const camillaLink = (r.fields[detalleCamillaFields.CAMILLA_LINK] as string[])?.[0];
      const elementoLink = (r.fields[detalleCamillaFields.ELEMENTO_LINK] as string[])?.[0];

      return {
        id: r.id,
        camillaNombre: camillaLink ? camillaNames[camillaLink] : "",
        elementoNombre: elementoLink ? elementoNames[elementoLink] : "",
        estadoElemento: (r.fields[detalleCamillaFields.ESTADO_ELEMENTO] as string) || "",
        cantidad: (r.fields[detalleCamillaFields.CANTIDAD] as string) || "",
        observaciones: (r.fields[detalleCamillaFields.OBSERVACIONES] as string) || "",
      };
    });

    // ── 6. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respCamillaTableId);
    const respFilter = `FIND('${inspRecord.id}', {${respCamillaFields.INSPECCION_LINK}}) > 0`;
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders(), { filterByFormula: respFilter });

    const responsables: Responsable[] = respRecords.map((r) => ({
      id: r.id,
      tipo: (r.fields[respCamillaFields.TIPO] as string) || "",
      nombre: (r.fields[respCamillaFields.NOMBRE] as string) || "",
      cargo: (r.fields[respCamillaFields.CARGO] as string) || "",
      firmado: (r.fields[respCamillaFields.FIRMADO] as boolean) || false,
      fechaFirma: (r.fields[respCamillaFields.FECHA_FIRMA] as string) || "",
    }));

    // ── 7. Construir inspección completa ────────────────
    const inspeccion: InspeccionCompleta = {
      recordId: inspRecord.id,
      idInspeccion: (inspRecord.fields[inspCamillaFields.ID] as string) || "",
      fecha: (inspRecord.fields[inspCamillaFields.FECHA] as string) || "",
      inspector: (inspRecord.fields[inspCamillaFields.INSPECTOR] as string) || "",
      cargoInspector: (inspRecord.fields[inspCamillaFields.CARGO_INSPECTOR] as string) || "",
      estado: (inspRecord.fields[inspCamillaFields.ESTADO] as string) || "",
      observaciones: (inspRecord.fields[inspCamillaFields.OBSERVACIONES] as string) || "",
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
    console.error("Error en POST /api/inspecciones-camilla/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
