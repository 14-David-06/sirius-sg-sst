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

const FORMATO = FORMATOS.INSPECCION_KIT_DERRAMES;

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

interface DetalleKitDer {
  id: string;
  kitNombre: string;
  elementoNombre: string;
  estadoElemento: string;
  cantidad: string;
  fechaVencimiento: string;
  observaciones: string;
}

interface Verificacion {
  conoceProcedimiento: string;
  almacenamientoAdecuado: string;
  rotuladoSenalizado: string;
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
  detalles: DetalleKitDer[];
  verificaciones: Verificacion | null;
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
// Generar PDF de inspección de kit de derrames (PRC-SST-001 v02)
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

  // ── Detalle por kit ──────────────────────────────
  if (insp.detalles.length === 0) {
    y = parrafo(doc, "No se registraron elementos en esta inspección.", y, { estilo: "italic" });
  } else {
    const detallesPorKit: Record<string, DetalleKitDer[]> = {};
    insp.detalles.forEach((det) => {
      const kit = det.kitNombre || "Sin kit";
      if (!detallesPorKit[kit]) detallesPorKit[kit] = [];
      detallesPorKit[kit].push(det);
    });

    for (const kit of Object.keys(detallesPorKit).sort()) {
      const elementos = detallesPorKit[kit];

      // La franja y al menos una fila de la tabla van juntas.
      y = asegurarEspacio(doc, y, 24);
      y = bandaEncabezado(
        doc,
        `${kit.toUpperCase()} · ${elementos.length} ${elementos.length === 1 ? "elemento" : "elementos"}`,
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

  // ── Verificaciones generales del kit ──────────────────
  if (insp.verificaciones) {
    y = asegurarEspacio(doc, y, 30);
    y = tituloSeccion(doc, "Verificaciones generales del kit", y);
    autoTable(doc, {
      ...opcionesTabla(doc),
      startY: y,
      head: [["Criterio", "Cumple"]],
      body: [
        ["Responsable conoce el procedimiento", insp.verificaciones.conoceProcedimiento],
        ["Almacenamiento adecuado", insp.verificaciones.almacenamientoAdecuado],
        ["Rotulado / señalizado", insp.verificaciones.rotuladoSenalizado],
      ].map(([criterio, valor]) => [
        criterio,
        {
          content: celdaPdf(valor),
          styles: { halign: "center" as const, ...estiloResultado(valor === "No") },
        },
      ]),
      columnStyles: { 1: { cellWidth: 40 } },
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
// POST /api/inspecciones-kit-derrames/exportar-pdf
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion } = await request.json();

    const {
      inspKitDerFields,
      detalleKitDerFields,
      verificacionesKitDerFields,
      respKitDerFields,
      kitsDerFields,
      elementosKitDerFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspección ───────────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspKitDerTableId);
    const extraParams: Record<string, string> = {};

    if (idInspeccion) {
      extraParams.filterByFormula = `{${inspKitDerFields.ID}} = '${idInspeccion}'`;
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
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleKitDerTableId);
    const detalleFilter = `FIND('${inspRecord.id}', {${detalleKitDerFields.INSPECCION_LINK}}) > 0`;
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders(), { filterByFormula: detalleFilter });

    // ── 3. Obtener nombres de kits ──────────────────────
    const kitIds = detalleRecords
      .map((r) => (r.fields[detalleKitDerFields.KIT_LINK] as string[])?.[0])
      .filter(Boolean) as string[];

    const kitNames: Record<string, string> = {};
    const uniqueKitIds = [...new Set(kitIds)];

    for (let i = 0; i < uniqueKitIds.length; i += 10) {
      const batch = uniqueKitIds.slice(i, i + 10);
      const formula = `OR(${batch.map((kid) => `RECORD_ID()='${kid}'`).join(",")})`;
      const ktParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const ktRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.kitsDerTableId)}?${ktParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (ktRes.ok) {
        const ktData: AirtableResponse = await ktRes.json();
        ktData.records.forEach((r) => {
          kitNames[r.id] = (r.fields[kitsDerFields.NOMBRE] as string) || (r.fields[kitsDerFields.CODIGO] as string) || "";
        });
      }
    }

    // ── 4. Obtener nombres de elementos ─────────────────
    const elementoIds = detalleRecords
      .map((r) => (r.fields[detalleKitDerFields.ELEMENTO_LINK] as string[])?.[0])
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
        `${getSGSSTUrl(airtableSGSSTConfig.elementosKitDerTableId)}?${elParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (elRes.ok) {
        const elData: AirtableResponse = await elRes.json();
        elData.records.forEach((r) => {
          elementoNames[r.id] = (r.fields[elementosKitDerFields.NOMBRE] as string) || "";
        });
      }
    }

    // ── 5. Mapear detalles ──────────────────────────────
    const detalles: DetalleKitDer[] = detalleRecords.map((r) => {
      const kitLink = (r.fields[detalleKitDerFields.KIT_LINK] as string[])?.[0];
      const elementoLink = (r.fields[detalleKitDerFields.ELEMENTO_LINK] as string[])?.[0];

      return {
        id: r.id,
        kitNombre: kitLink ? kitNames[kitLink] : "",
        elementoNombre: elementoLink ? elementoNames[elementoLink] : "",
        estadoElemento: (r.fields[detalleKitDerFields.ESTADO_ELEMENTO] as string) || "",
        cantidad: (r.fields[detalleKitDerFields.CANTIDAD] as string) || "",
        fechaVencimiento: (r.fields[detalleKitDerFields.FECHA_VENCIMIENTO] as string) || "",
        observaciones: (r.fields[detalleKitDerFields.OBSERVACIONES] as string) || "",
      };
    });

    // ── 6. Obtener verificaciones ───────────────────────
    const verUrl = getSGSSTUrl(airtableSGSSTConfig.verificacionesKitDerTableId);
    const verFilter = `FIND('${inspRecord.id}', {${verificacionesKitDerFields.INSPECCION_LINK}}) > 0`;
    const verRecords = await fetchAllRecords(verUrl, getSGSSTHeaders(), { filterByFormula: verFilter });

    const verificaciones: Verificacion | null = verRecords.length > 0 ? {
      conoceProcedimiento: (verRecords[0].fields[verificacionesKitDerFields.CONOCE_PROCEDIMIENTO] as string) || "",
      almacenamientoAdecuado: (verRecords[0].fields[verificacionesKitDerFields.ALMACENAMIENTO_ADECUADO] as string) || "",
      rotuladoSenalizado: (verRecords[0].fields[verificacionesKitDerFields.ROTULADO_SENALIZADO] as string) || "",
    } : null;

    // ── 7. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respKitDerTableId);
    const respFilter = `FIND('${inspRecord.id}', {${respKitDerFields.INSPECCION_LINK}}) > 0`;
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders(), { filterByFormula: respFilter });

    const responsables: Responsable[] = respRecords.map((r) => ({
      id: r.id,
      tipo: (r.fields[respKitDerFields.TIPO] as string) || "",
      nombre: (r.fields[respKitDerFields.NOMBRE] as string) || "",
      cargo: (r.fields[respKitDerFields.CARGO] as string) || "",
      firmado: (r.fields[respKitDerFields.FIRMADO] as boolean) || false,
      fechaFirma: (r.fields[respKitDerFields.FECHA_FIRMA] as string) || "",
    }));

    // ── 8. Construir inspección completa ────────────────
    const inspeccion: InspeccionCompleta = {
      recordId: inspRecord.id,
      idInspeccion: (inspRecord.fields[inspKitDerFields.ID] as string) || "",
      fecha: (inspRecord.fields[inspKitDerFields.FECHA] as string) || "",
      inspector: (inspRecord.fields[inspKitDerFields.INSPECTOR] as string) || "",
      cargoInspector: (inspRecord.fields[inspKitDerFields.CARGO_INSPECTOR] as string) || "",
      estado: (inspRecord.fields[inspKitDerFields.ESTADO] as string) || "",
      observaciones: (inspRecord.fields[inspKitDerFields.OBSERVACIONES] as string) || "",
      detalles,
      verificaciones,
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
    console.error("Error en POST /api/inspecciones-kit-derrames/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
