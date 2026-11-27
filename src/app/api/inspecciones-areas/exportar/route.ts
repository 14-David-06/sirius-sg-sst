import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { ARGB, formatearFecha } from "@/lib/documentos/estandar";
import {
  FORMATOS,
  nombreArchivo,
  type FormatoControlado,
} from "@/lib/documentos/listadoMaestro";
import {
  FUENTE,
  aplicarMembrete,
  configurarHoja,
  estiloCelda,
  estiloEncabezado,
  estiloEtiqueta,
  estiloValor,
  filaEncabezado,
  valorCelda,
} from "@/lib/documentos/excel";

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

// ══════════════════════════════════════════════════════════
// Formatos FT-SST-060…063 por área — estándar PRC-SST-001 v02
// ══════════════════════════════════════════════════════════
const FORMATO_AREA: Record<string, FormatoControlado> = {
  Pirólisis: FORMATOS.INSPECCION_AREA_PIROLISIS,
  Laboratorio: FORMATOS.INSPECCION_AREA_LABORATORIO,
  Bodega: FORMATOS.INSPECCION_AREA_BODEGA,
  Administrativa: FORMATOS.INSPECCION_AREA_ADMINISTRATIVA,
};

/** Formato del área; un área fuera del catálogo conserva el FT-SST-060 de siempre. */
function formatoDeArea(area: string): FormatoControlado {
  return (
    FORMATO_AREA[area] || {
      ...FORMATOS.INSPECCION_AREA_PIROLISIS,
      titulo: `Inspección de Área: ${area}`,
      nombreCorto: "INSPECCION-AREA",
    }
  );
}

const TOTAL_COLS = 6;

/** Combina un rango de una fila y le aplica `estilo` a todas sus celdas. */
function celdaRango(
  ws: ExcelJS.Worksheet,
  fila: number,
  desde: number,
  hasta: number,
  valor: string | number,
  estilo: (cell: ExcelJS.Cell) => void
): ExcelJS.Cell {
  if (hasta > desde) ws.mergeCells(fila, desde, fila, hasta);
  for (let c = desde; c <= hasta; c++) estilo(ws.getCell(fila, c));
  const cell = ws.getCell(fila, desde);
  cell.value = valor;
  return cell;
}

// ══════════════════════════════════════════════════════════
// Generar hoja de inspección con formato institucional
// ══════════════════════════════════════════════════════════
function generarHojaInspeccion(wb: ExcelJS.Workbook, insp: InspeccionCompleta) {
  const sheetName = insp.idInspeccion.substring(0, 31);
  const ws = wb.addWorksheet(sheetName);

  // Configurar anchos de columna. El elemento a inspeccionar ocupa A:B; la
  // columna A sola recibe el logo y las etiquetas del bloque de datos.
  ws.columns = [
    { width: 14 },  // A: Elementos a inspeccionar (1/2) · logo · etiquetas
    { width: 25 },  // B: Elementos a inspeccionar (2/2)
    { width: 8 },   // C: B (Bueno)
    { width: 8 },   // D: M (Malo)
    { width: 8 },   // E: N/A
    { width: 30 },  // F: Observación
  ];

  const formatoArea = formatoDeArea(insp.area);

  // ═══════════════════════════════════════════════════════
  // MEMBRETE INSTITUCIONAL
  // ═══════════════════════════════════════════════════════
  let row = aplicarMembrete(wb, ws, formatoArea, {
    logo: [1, 1],
    titulo: [2, 5],
    datos: [6, 6],
  });

  // ═══════════════════════════════════════════════════════
  // DATOS DE LA INSPECCIÓN - Tipos correctos según Airtable
  // ═══════════════════════════════════════════════════════

  const responsableArea = insp.responsables.find(r =>
    r.tipo === "Responsable Área" || r.tipo === "Responsable del Área"
  ) || { nombre: "", cargo: "" };
  const responsableInsp = insp.responsables.find(r =>
    r.tipo === "Responsable" || r.tipo === "Responsable SST" || r.tipo === "Responsable de Inspección"
  ) || { nombre: insp.inspector, cargo: "" };

  const par = (
    etiqueta: [number, number],
    valor: [number, number],
    textoEtiqueta: string,
    textoValor: string | null | undefined
  ) => {
    celdaRango(ws, row, etiqueta[0], etiqueta[1], textoEtiqueta, (c) => estiloEtiqueta(c, { tamano: 9 }));
    celdaRango(ws, row, valor[0], valor[1], valorCelda(textoValor), (c) => estiloValor(c, { tamano: 9 }));
    ws.getRow(row).height = 24;
  };

  par([1, 1], [2, 2], "CONSECUTIVO", insp.idInspeccion);
  par([3, 5], [6, 6], "ESTADO", insp.estado);
  row++;
  par([1, 1], [2, 2], "FECHA DE INSPECCIÓN", formatearFecha(insp.fecha));
  par([3, 5], [6, 6], "RESPONSABLE DEL ÁREA", responsableArea.nombre);
  row++;
  par([1, 1], [2, 2], "RESPONSABLE INSPECCIÓN", responsableInsp.nombre || insp.inspector);
  par([3, 5], [6, 6], "CARGO RESP. DEL ÁREA", responsableArea.cargo);
  row++;
  par([1, 1], [2, 6], "CARGO RESP. INSPECCIÓN", responsableInsp.cargo);
  row++;

  ws.getRow(row).height = 8;
  row++;

  // ═══════════════════════════════════════════════════════
  // TABLA DE CRITERIOS POR CATEGORÍA
  // ═══════════════════════════════════════════════════════

  const criteriosPorCategoria: Record<string, Criterio[]> = {};
  insp.criterios.forEach(c => {
    if (!criteriosPorCategoria[c.categoria]) {
      criteriosPorCategoria[c.categoria] = [];
    }
    criteriosPorCategoria[c.categoria].push(c);
  });

  const categorias = sortCategorias(Object.keys(criteriosPorCategoria));

  // Header de la tabla (dos filas)
  ws.mergeCells(row, 1, row + 1, 2);
  ws.getCell(row, 1).value = "ELEMENTOS A INSPECCIONAR";
  for (let r2 = row; r2 <= row + 1; r2++) {
    for (let c = 1; c <= 2; c++) estiloEncabezado(ws.getCell(r2, c), { tamano: 9 });
  }
  celdaRango(ws, row, 3, TOTAL_COLS, "CALIFICACIÓN", (c) => estiloEncabezado(c, { tamano: 9 }));
  ws.getRow(row).height = 18;
  row++;

  // Sub-encabezados B | M | N/A | OBSERVACIÓN
  ["B", "M", "N/A", "OBSERVACIÓN"].forEach((texto, i) => {
    ws.getCell(row, i + 3).value = texto;
  });
  filaEncabezado(ws, row, 3, TOTAL_COLS, { alto: 18, tamano: 8 });
  const filaCabecera = row;
  row++;

  // Iterar por cada categoría
  categorias.forEach(categoria => {
    // Fila de categoría
    const catCell = celdaRango(ws, row, 1, TOTAL_COLS, categoria, (c) => estiloEtiqueta(c, { tamano: 9 }));
    catCell.alignment = { vertical: "middle", horizontal: "left" };
    ws.getRow(row).height = 18;
    row++;

    // Criterios de esta categoría. La casilla marcada lleva «X»; las otras
    // dos quedan en blanco porque son opciones no elegidas, no datos faltantes.
    const criterios = criteriosPorCategoria[categoria];
    criterios.forEach((crit, idx) => {
      const malo = crit.condicion === "Malo";

      celdaRango(ws, row, 1, 2, valorCelda(crit.criterio), (c) =>
        estiloCelda(c, idx, { tamano: 8, negrita: malo })
      );

      [
        crit.condicion === "Bueno",
        crit.condicion === "Malo",
        crit.condicion === "NA",
      ].forEach((marcada, i) => {
        const cell = ws.getCell(row, i + 3);
        cell.value = marcada ? "X" : "";
        estiloCelda(cell, idx, { tamano: 9, horizontal: "center", negrita: true });
      });

      const obsCell = ws.getCell(row, 6);
      obsCell.value = valorCelda(crit.observacion);
      estiloCelda(obsCell, idx, { tamano: 8 });

      ws.getRow(row).height = crit.criterio.length > 52 ? 30 : 18;
      row++;
    });
  });

  // ═══════════════════════════════════════════════════════
  // SECCIÓN DE ACCIONES CORRECTIVAS
  // ═══════════════════════════════════════════════════════
  row++;
  celdaRango(ws, row, 1, 2, "ACCIONES PREVENTIVAS, CORRECTIVAS O DE MEJORA", (c) => estiloEncabezado(c, { tamano: 9 }));
  celdaRango(ws, row, 3, 5, "RESPONSABLE", (c) => estiloEncabezado(c, { tamano: 9 }));
  celdaRango(ws, row, 6, 6, "FECHA PROPUESTA DE CIERRE", (c) => estiloEncabezado(c, { tamano: 9 }));
  ws.getRow(row).height = 24;
  row++;

  // Filas de acciones (mínimo 3: las vacías se diligencian a mano)
  const minAcciones = Math.max(insp.acciones.length, 3);
  for (let i = 0; i < minAcciones; i++) {
    const accion = insp.acciones[i];
    const valores: [number, number, string][] = accion
      ? [
          [1, 2, String(valorCelda(accion.descripcion))],
          [3, 5, String(valorCelda(accion.responsable))],
          [6, 6, formatearFecha(accion.fechaPropuesta)],
        ]
      : [[1, 2, ""], [3, 5, ""], [6, 6, ""]];
    valores.forEach(([desde, hasta, valor], j) => {
      celdaRango(ws, row, desde, hasta, valor, (c) =>
        estiloCelda(c, i, { tamano: 8, horizontal: j === 0 ? "left" : "center" })
      );
    });
    ws.getRow(row).height = 25;
    row++;
  }

  // ═══════════════════════════════════════════════════════
  // SECCIÓN DE FIRMAS - 3 PARTICIPANTES (Tipos correctos)
  // ═══════════════════════════════════════════════════════
  row += 2;

  // Obtener los 3 responsables - Tipos correctos según Airtable
  const firmaSST = insp.responsables.find(r =>
    r.tipo === "Responsable" || r.tipo === "Responsable SST" || r.tipo === "Responsable de Inspección"
  ) || { nombre: insp.inspector, cargo: "Responsable SST", cedula: "" };

  const firmaCOPASST = insp.responsables.find(r =>
    r.tipo === "COPASST" || r.tipo === "Integrante COPASST" || r.tipo === "Responsable del COPASST"
  ) || { nombre: "", cargo: "Integrante COPASST", cedula: "" };

  const firmaAreaResp = insp.responsables.find(r =>
    r.tipo === "Responsable Área" || r.tipo === "Responsable del Área"
  ) || { nombre: "", cargo: "Responsable del Área", cedula: "" };

  const firmas = [
    { tramo: [1, 2], titulo: "FIRMA DEL RESPONSABLE DEL COPASST", nombre: firmaCOPASST.nombre, cargo: firmaCOPASST.cargo || "Integrante COPASST" },
    { tramo: [3, 5], titulo: "FIRMA DEL RESPONSABLE DE INSPECCIÓN", nombre: firmaSST.nombre || insp.inspector, cargo: firmaSST.cargo || "Responsable SST" },
    { tramo: [6, 6], titulo: "FIRMA RESPONSABLE DEL ÁREA", nombre: firmaAreaResp.nombre, cargo: firmaAreaResp.cargo || "Responsable del Área" },
  ];

  const lineaGris: Partial<ExcelJS.Border> = { style: "thin", color: { argb: ARGB.GRIS_CLARO } };

  // Espacios en blanco para firmar
  firmas.forEach(({ tramo: [desde, hasta] }) => {
    ws.mergeCells(row, desde, row + 3, hasta);
    for (let r2 = row; r2 <= row + 3; r2++) {
      for (let c = desde; c <= hasta; c++) {
        ws.getCell(r2, c).border = {
          top: r2 === row ? lineaGris : undefined,
          left: c === desde ? lineaGris : undefined,
          right: c === hasta ? lineaGris : undefined,
        };
      }
    }
  });
  ws.getRow(row).height = 50;
  row += 4;

  // Rol, nombre y cargo bajo cada espacio
  const lineas: ((f: (typeof firmas)[number]) => { texto: string; fuente: Partial<ExcelJS.Font> })[] = [
    (f) => ({ texto: f.titulo, fuente: { name: FUENTE, size: 8, bold: true, color: { argb: ARGB.NEGRO } } }),
    (f) => ({ texto: String(valorCelda(f.nombre)), fuente: { name: FUENTE, size: 8, color: { argb: ARGB.GRIS_AUXILIAR } } }),
    (f) => ({ texto: `CARGO: ${f.cargo}`, fuente: { name: FUENTE, size: 7, color: { argb: ARGB.GRIS_AUXILIAR } } }),
  ];
  lineas.forEach((linea, li) => {
    const ultima = li === lineas.length - 1;
    firmas.forEach((f) => {
      const [desde, hasta] = f.tramo;
      if (hasta > desde) ws.mergeCells(row, desde, row, hasta);
      const { texto, fuente } = linea(f);
      const cell = ws.getCell(row, desde);
      cell.value = texto;
      cell.font = fuente;
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      for (let c = desde; c <= hasta; c++) {
        ws.getCell(row, c).border = {
          top: li === 0 ? { style: "thin", color: { argb: ARGB.GRIS_AUXILIAR } } : undefined,
          left: c === desde ? lineaGris : undefined,
          right: c === hasta ? lineaGris : undefined,
          bottom: ultima ? lineaGris : undefined,
        };
      }
    });
    ws.getRow(row).height = li === 0 ? 24 : 16;
    row++;
  });

  // ── Impresión: A4 vertical; membrete, datos y encabezado en cada hoja ──
  configurarHoja(ws, { orientacion: "portrait", papel: "a4", filasRepetir: `1:${filaCabecera}` });
  ws.pageSetup.printArea = `A1:F${row - 1}`;
}

// ══════════════════════════════════════════════════════════
// POST /api/inspecciones-areas/exportar
// Exporta las inspecciones de áreas a Excel con formato institucional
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
        });
      });
    });

    // ── 5. Construir lista completa ─────────────────────
    const inspecciones: InspeccionCompleta[] = cabeceraRecords.map((r) => ({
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
    }));

    // ══════════════════════════════════════════════════════
    // Generar Excel
    // ══════════════════════════════════════════════════════
    const wb = new ExcelJS.Workbook();
    wb.creator = "Sirius SG-SST";
    wb.created = new Date();

    inspecciones.forEach((insp) => {
      generarHojaInspeccion(wb, insp);
    });

    const buffer = await wb.xlsx.writeBuffer();
    // Un solo formato (una inspección o un área) lleva su código; un
    // consolidado de varias áreas mezcla FT-SST-060…063 y no lleva uno solo.
    const hoy = new Date().toISOString().split("T")[0];
    const areasExportadas = new Set(inspecciones.map((i) => i.area));
    const filename = idInspeccion
      ? nombreArchivo(formatoDeArea(inspecciones[0].area), "xlsx", idInspeccion)
      : areasExportadas.size === 1
        ? nombreArchivo(formatoDeArea(inspecciones[0].area), "xlsx", `CONSOLIDADO_${hoy}`)
        : `INSPECCIONES-AREAS_CONSOLIDADO_${hoy}.xlsx`;

    return new Response(buffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-areas/exportar:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
