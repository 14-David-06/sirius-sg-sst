import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { jsPDF } from "jspdf";
import autoTable, { type CellInput } from "jspdf-autotable";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { SIN_DATO_PDF, formatearFecha } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo, type FormatoControlado } from "@/lib/documentos/listadoMaestro";
import {
  ESTILO_CELDA_ENCABEZADO,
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
  textoPdf,
  tituloSeccion,
} from "@/lib/documentos/pdf";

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

interface Criterio {
  id: string;
  inspeccionId: string;
  categoria: string;
  criterio: string;
  condicion: string;
  observacion: string;
}

interface Accion {
  id: string;
  inspeccionId: string;
  descripcion: string;
  tipo: string;
  responsable: string;
  fechaPropuesta: string;
  estado: string;
}

interface Responsable {
  id: string;
  inspeccionId: string;
  tipo: string;
  nombre: string;
  cedula: string;
  cargo: string;
  fechaFirma: string;
  firmaHash?: string;
}

interface InspeccionCompleta {
  id: string;
  recordId: string;
  idInspeccion: string;
  fecha: string;
  inspector: string;
  area: string;
  estado: string;
  observaciones: string;
  urlDocumento: string | null;
  fechaExportacion: string | null;
  criterios: Criterio[];
  acciones: Accion[];
  responsables: Responsable[];
}

// ══════════════════════════════════════════════════════════
// Códigos de Formato por Área
// ══════════════════════════════════════════════════════════
// Códigos del Listado Maestro: src/lib/documentos/listadoMaestro.ts
const FORMATO_AREA: Record<string, FormatoControlado> = {
  Pirólisis: FORMATOS.INSPECCION_AREA_PIROLISIS,
  Laboratorio: FORMATOS.INSPECCION_AREA_LABORATORIO,
  Bodega: FORMATOS.INSPECCION_AREA_BODEGA,
  Administrativa: FORMATOS.INSPECCION_AREA_ADMINISTRATIVA,
};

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

// Ordenar categorías según el formato oficial
const CATEGORIA_ORDER = [
  "Condiciones Locativas",
  "Equipos de proceso",
  "Seguridad y emergencias",
  "Riesgos Químicos",
  "Almacenamiento Temporal",
  "Uso de herramientas menores",
  "Riesgo Ambiental",
];

function sortCategorias(categorias: string[]): string[] {
  return categorias.sort((a, b) => {
    const idxA = CATEGORIA_ORDER.findIndex(c => c.toLowerCase() === a.toLowerCase());
    const idxB = CATEGORIA_ORDER.findIndex(c => c.toLowerCase() === b.toLowerCase());
    if (idxA === -1 && idxB === -1) return a.localeCompare(b);
    if (idxA === -1) return 1;
    if (idxB === -1) return -1;
    return idxA - idxB;
  });
}

/** Formato del Listado Maestro que corresponde al área inspeccionada. */
function formatoDeArea(area: string): FormatoControlado {
  return (
    FORMATO_AREA[area] ?? {
      // Un área nueva conserva el código de la plantilla general de áreas
      // hasta que el custodio le asigne uno propio en el FT-SST-055.
      ...FORMATOS.INSPECCION_AREA_PIROLISIS,
      titulo: `Inspección de Área: ${area}`,
    }
  );
}

// ══════════════════════════════════════════════════════════
// Generar PDF con formato institucional (PRC-SST-001 v02)
// ══════════════════════════════════════════════════════════
function generarPDFInspeccion(insp: InspeccionCompleta): Buffer {
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "letter",
    compress: true,
  });

  let y = Y_CONTENIDO;

  // ── Datos de la inspección ────────────────────────────
  const responsableArea = insp.responsables.find(r =>
    r.tipo === "Responsable Área" || r.tipo === "Responsable del Área"
  );
  const responsableInsp = insp.responsables.find(r =>
    r.tipo === "Responsable" || r.tipo === "Responsable SST" || r.tipo === "Responsable de Inspección"
  );

  y = tablaDatos(
    doc,
    [
      ["Consecutivo", insp.idInspeccion],
      ["Fecha de inspección", formatearFecha(insp.fecha)],
      ["Área", insp.area],
      ["Estado", insp.estado],
      ["Responsable del área", responsableArea?.nombre],
      ["Cargo", responsableArea?.cargo],
      ["Resp. inspección", responsableInsp?.nombre || insp.inspector],
      ["Cargo inspector", responsableInsp?.cargo],
    ],
    y,
    { anchoEtiqueta: 34 }
  );
  y += 6;

  // ── Criterios por categoría ───────────────────────────
  const criteriosPorCategoria: Record<string, Criterio[]> = {};
  insp.criterios.forEach(c => {
    if (!criteriosPorCategoria[c.categoria]) {
      criteriosPorCategoria[c.categoria] = [];
    }
    criteriosPorCategoria[c.categoria].push(c);
  });

  const tableBody: CellInput[][] = [];
  for (const categoria of sortCategorias(Object.keys(criteriosPorCategoria))) {
    // Fila de categoría: encabezado del grupo, a todo lo ancho.
    tableBody.push([
      {
        content: textoPdf(categoria).toUpperCase(),
        colSpan: 5,
        styles: { ...ESTILO_CELDA_ENCABEZADO, halign: "left" },
      },
    ]);
    for (const crit of criteriosPorCategoria[categoria]) {
      const malo = crit.condicion === "Malo";
      tableBody.push([
        celdaPdf(crit.criterio),
        crit.condicion === "Bueno" ? "X" : "",
        { content: malo ? "X" : "", styles: estiloResultado(malo) },
        crit.condicion === "NA" ? "X" : "",
        celdaPdf(crit.observacion),
      ]);
    }
  }

  if (tableBody.length === 0) {
    y = parrafo(doc, "No se registraron criterios en esta inspección.", y, { estilo: "italic" });
  } else {
    autoTable(doc, {
      ...opcionesTabla(doc),
      startY: y,
      head: [["Elementos a inspeccionar", "B", "M", "N/A", "Observación"]],
      body: tableBody,
      columnStyles: {
        0: { cellWidth: 80 },
        1: { cellWidth: 10, halign: "center" },
        2: { cellWidth: 10, halign: "center" },
        3: { cellWidth: 10, halign: "center" },
        4: { cellWidth: "auto" },
      },
    });
    y = finTabla(doc) + 6;
  }

  // ── Acciones correctivas ──────────────────────────────
  // Se dejan al menos tres filas: el formato impreso se diligencia a mano
  // cuando la inspección no registró acciones.
  const accionesBody: string[][] = [];
  const minAcciones = Math.max(insp.acciones.length, 3);
  for (let i = 0; i < minAcciones; i++) {
    const accion = insp.acciones[i];
    accionesBody.push(
      accion
        ? [
            celdaPdf(accion.descripcion),
            celdaPdf(accion.responsable),
            formatearFecha(accion.fechaPropuesta, SIN_DATO_PDF),
          ]
        : ["", "", ""]
    );
  }

  y = asegurarEspacio(doc, y, 30);
  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Acciones preventivas, correctivas o de mejora", "Responsable", "Fecha propuesta"]],
    body: accionesBody,
    columnStyles: {
      0: { cellWidth: "auto" },
      1: { cellWidth: 40, halign: "center" },
      2: { cellWidth: 32, halign: "center" },
    },
    bodyStyles: { minCellHeight: 9 },
  });
  y = finTabla(doc) + 6;

  // ── Observaciones generales ───────────────────────────
  if (insp.observaciones) {
    y = tituloSeccion(doc, "Observaciones generales", y);
    y = parrafo(doc, insp.observaciones, y);
    y += 4;
  }

  // ── Responsables y firmas ─────────────────────────────
  const firmaCOPASST = insp.responsables.find(r =>
    r.tipo === "COPASST" || r.tipo === "Integrante COPASST" || r.tipo === "Responsable del COPASST"
  );
  const firmaResponsable = insp.responsables.find(r =>
    r.tipo === "Responsable" || r.tipo === "Responsable SST" || r.tipo === "Responsable de Inspección"
  );
  const firmaAreaResp = insp.responsables.find(r =>
    r.tipo === "Responsable Área" || r.tipo === "Responsable del Área"
  );

  y = asegurarEspacio(doc, y, 52);
  y = tituloSeccion(doc, "Responsables y firmas", y);
  y += 2;
  bloqueFirmas(
    doc,
    [
      {
        rol: "Responsable del COPASST",
        nombre: firmaCOPASST?.nombre,
        cargo: firmaCOPASST?.cargo || "Integrante COPASST",
        fecha: formatearFecha(firmaCOPASST?.fechaFirma, "") || null,
        imagen: extractSignatureDataUrl(firmaCOPASST?.firmaHash),
      },
      {
        rol: "Responsable de inspección",
        nombre: firmaResponsable?.nombre || insp.inspector,
        cargo: firmaResponsable?.cargo || "Responsable SST",
        fecha: formatearFecha(firmaResponsable?.fechaFirma, "") || null,
        imagen: extractSignatureDataUrl(firmaResponsable?.firmaHash),
      },
      {
        rol: "Responsable del área",
        nombre: firmaAreaResp?.nombre,
        cargo: firmaAreaResp?.cargo || "Responsable del Área",
        fecha: formatearFecha(firmaAreaResp?.fechaFirma, "") || null,
        imagen: extractSignatureDataUrl(firmaAreaResp?.firmaHash),
      },
    ],
    y,
    { porFila: 3 }
  );

  aplicarMembreteYPie(doc, formatoDeArea(insp.area));
  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// POST /api/inspecciones-areas/exportar-pdf
// Exporta las inspecciones de áreas a PDF con formato institucional
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { area, estado, idInspeccion } = await request.json();

    const {
      inspeccionesAreasFields,
      detalleInspeccionAreasFields,
      accionesCorrectivasAreasFields,
      respInspeccionAreasFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspecciones ─────────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspeccionesAreasTableId);
    const filters: string[] = [];

    if (idInspeccion) {
      filters.push(`{${inspeccionesAreasFields.ID}} = '${idInspeccion}'`);
    } else {
      if (area && area !== "Todas") {
        filters.push(`{${inspeccionesAreasFields.AREA}} = '${area}'`);
      }
      if (estado && estado !== "Todos") {
        filters.push(`{${inspeccionesAreasFields.ESTADO}} = '${estado}'`);
      }
    }

    const filterFormula = filters.length > 0
      ? filters.length === 1 ? filters[0] : `AND(${filters.join(", ")})`
      : "";

    const extraParams: Record<string, string> = {
      [`sort[0][field]`]: inspeccionesAreasFields.FECHA,
      [`sort[0][direction]`]: "desc",
    };
    if (filterFormula) extraParams.filterByFormula = filterFormula;

    const cabeceraRecords = await fetchAllRecords(url, getSGSSTHeaders(), extraParams);

    if (cabeceraRecords.length === 0) {
      return NextResponse.json(
        { success: false, message: "No hay inspecciones para exportar" },
        { status: 400 }
      );
    }

    // ── 2. Obtener detalles (criterios) ─────────────────
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleInspeccionAreasTableId);
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders());

    const criteriosMap: Record<string, Criterio[]> = {};
    detalleRecords.forEach((r) => {
      const links = r.fields[detalleInspeccionAreasFields.INSPECCION_LINK] as string[] || [];
      links.forEach((inspId) => {
        if (!criteriosMap[inspId]) criteriosMap[inspId] = [];
        criteriosMap[inspId].push({
          id: r.id,
          inspeccionId: inspId,
          categoria: (r.fields[detalleInspeccionAreasFields.CATEGORIA] as string) || "",
          criterio: (r.fields[detalleInspeccionAreasFields.CRITERIO] as string) || "",
          condicion: (r.fields[detalleInspeccionAreasFields.CONDICION] as string) || "",
          observacion: (r.fields[detalleInspeccionAreasFields.OBSERVACION] as string) || "",
        });
      });
    });

    // ── 3. Obtener acciones correctivas ─────────────────
    const accionesUrl = getSGSSTUrl(airtableSGSSTConfig.accionesCorrectivasAreasTableId);
    const accionesRecords = await fetchAllRecords(accionesUrl, getSGSSTHeaders());

    const accionesMap: Record<string, Accion[]> = {};
    accionesRecords.forEach((r) => {
      const links = r.fields[accionesCorrectivasAreasFields.INSPECCION_LINK] as string[] || [];
      links.forEach((inspId) => {
        if (!accionesMap[inspId]) accionesMap[inspId] = [];
        accionesMap[inspId].push({
          id: r.id,
          inspeccionId: inspId,
          descripcion: (r.fields[accionesCorrectivasAreasFields.DESCRIPCION] as string) || "",
          tipo: (r.fields[accionesCorrectivasAreasFields.TIPO] as string) || "",
          responsable: (r.fields[accionesCorrectivasAreasFields.RESPONSABLE] as string) || "",
          fechaPropuesta: (r.fields[accionesCorrectivasAreasFields.FECHA_PROPUESTA] as string) || "",
          estado: (r.fields[accionesCorrectivasAreasFields.ESTADO] as string) || "",
        });
      });
    });

    // ── 4. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respInspeccionAreasTableId);
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders());

    const responsablesMap: Record<string, Responsable[]> = {};
    respRecords.forEach((r) => {
      const links = r.fields[respInspeccionAreasFields.INSPECCION_LINK] as string[] || [];
      links.forEach((inspId) => {
        if (!responsablesMap[inspId]) responsablesMap[inspId] = [];
        responsablesMap[inspId].push({
          id: r.id,
          inspeccionId: inspId,
          tipo: (r.fields[respInspeccionAreasFields.TIPO] as string) || "",
          nombre: (r.fields[respInspeccionAreasFields.NOMBRE] as string) || "",
          cedula: (r.fields[respInspeccionAreasFields.CEDULA] as string) || "",
          cargo: (r.fields[respInspeccionAreasFields.CARGO] as string) || "",
          fechaFirma: (r.fields[respInspeccionAreasFields.FECHA_FIRMA] as string) || "",
          firmaHash: (r.fields[respInspeccionAreasFields.FIRMA] as string) || undefined,
        });
      });
    });

    // ── 5. Generar PDF ──────────────────────────────────
    // Si es una sola inspección, generar PDF único
    if (idInspeccion && cabeceraRecords.length === 1) {
      const r = cabeceraRecords[0];
      const insp: InspeccionCompleta = {
        id: r.fields[inspeccionesAreasFields.ID] as string,
        recordId: r.id,
        idInspeccion: r.fields[inspeccionesAreasFields.ID] as string,
        fecha: r.fields[inspeccionesAreasFields.FECHA] as string,
        inspector: r.fields[inspeccionesAreasFields.INSPECTOR] as string,
        area: r.fields[inspeccionesAreasFields.AREA] as string,
        estado: r.fields[inspeccionesAreasFields.ESTADO] as string,
        observaciones: (r.fields[inspeccionesAreasFields.OBSERVACIONES] as string) || "",
        urlDocumento: (r.fields[inspeccionesAreasFields.URL_DOCUMENTO] as string) || null,
        fechaExportacion: (r.fields[inspeccionesAreasFields.FECHA_EXPORTACION] as string) || null,
        criterios: criteriosMap[r.id] || [],
        acciones: accionesMap[r.id] || [],
        responsables: responsablesMap[r.id] || [],
      };

      const pdfBuffer = generarPDFInspeccion(insp);
      const filename = nombreArchivo(formatoDeArea(insp.area), "pdf", insp.idInspeccion);

      return new NextResponse(new Uint8Array(pdfBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    // Si hay múltiples inspecciones, generar un PDF por cada una y combinar
    // Por simplicidad, generamos solo la primera
    const r = cabeceraRecords[0];
    const insp: InspeccionCompleta = {
      id: r.fields[inspeccionesAreasFields.ID] as string,
      recordId: r.id,
      idInspeccion: r.fields[inspeccionesAreasFields.ID] as string,
      fecha: r.fields[inspeccionesAreasFields.FECHA] as string,
      inspector: r.fields[inspeccionesAreasFields.INSPECTOR] as string,
      area: r.fields[inspeccionesAreasFields.AREA] as string,
      estado: r.fields[inspeccionesAreasFields.ESTADO] as string,
      observaciones: (r.fields[inspeccionesAreasFields.OBSERVACIONES] as string) || "",
      urlDocumento: (r.fields[inspeccionesAreasFields.URL_DOCUMENTO] as string) || null,
      fechaExportacion: (r.fields[inspeccionesAreasFields.FECHA_EXPORTACION] as string) || null,
      criterios: criteriosMap[r.id] || [],
      acciones: accionesMap[r.id] || [],
      responsables: responsablesMap[r.id] || [],
    };

    const pdfBuffer = generarPDFInspeccion(insp);
    const filename = nombreArchivo(formatoDeArea(insp.area), "pdf", insp.idInspeccion);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-areas/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
