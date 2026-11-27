import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { ARGB, formatearFecha } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo } from "@/lib/documentos/listadoMaestro";
import {
  FUENTE,
  aplicarMembrete,
  bandaEncabezado,
  configurarHoja,
  estiloCelda,
  estiloEncabezado,
  estiloEtiqueta,
  estiloValor,
  filaEncabezado,
  filasMembrete,
  tituloSeccion,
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

interface DetalleEquipo {
  id: string;
  inspeccionRecordId: string;
  idDetalle: string;
  categoria: string;
  area: string;
  equipoNombre: string;
  equipoCodigo: string;
  estadoGeneral: string;
  senalizacion: string;
  accesibilidad: string;
  presionManometro: string;
  manguera: string;
  pinSeguridad: string;
  soporteBase: string;
  completitud: string;
  estadoContenedor: string;
  estructura: string;
  correas: string;
  fechaVencimiento: string;
  observaciones: string;
  // Datos detallados parseados de observaciones (JSON embebido)
  observacionesLimpias: string;
  criteriosExtintor?: Record<string, { estado: string | null }>;
  infoExtintor?: { claseAgente: string; tipoExtintor: string; capacidad: string; fechaProximaRecarga: string };
  elementosBotiquin?: Record<string, { estado: string | null; cantidad: string; fechaVencimiento: string }>;
  elementosCamilla?: Record<string, { estado: string | null }>;
  elementosKit?: Record<string, { estado: string | null; cantidad: string; fechaVencimiento: string }>;
  verificacionesKit?: Record<string, { respuesta: boolean | null }>;
}

interface Responsable {
  id: string;
  inspeccionRecordId: string;
  idFirma: string;
  tipo: string;
  nombre: string;
  cedula: string;
  cargo: string;
  fechaFirma: string;
}

interface InspeccionCompleta {
  recordId: string;
  idInspeccion: string;
  fecha: string;
  inspector: string;
  estado: string;
  observaciones: string;
  detalles: DetalleEquipo[];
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
// Parser de datos detallados embebidos en observaciones
// ══════════════════════════════════════════════════════════
function parseObservacionesDetalladas(obs: string): {
  observacionesLimpias: string;
  criteriosExtintor?: Record<string, { estado: string | null }>;
  infoExtintor?: { claseAgente: string; tipoExtintor: string; capacidad: string; fechaProximaRecarga: string };
  elementosBotiquin?: Record<string, { estado: string | null; cantidad: string; fechaVencimiento: string }>;
  elementosCamilla?: Record<string, { estado: string | null }>;
  elementosKit?: Record<string, { estado: string | null; cantidad: string; fechaVencimiento: string }>;
  verificacionesKit?: Record<string, { respuesta: boolean | null }>;
} {
  const separador = "---DATOS_DETALLADOS---";
  const idx = obs.indexOf(separador);
  if (idx === -1) return { observacionesLimpias: obs };

  const obsLimpia = obs.substring(0, idx).trim();
  const jsonStr = obs.substring(idx + separador.length).trim();

  try {
    const datos = JSON.parse(jsonStr);
    return {
      observacionesLimpias: obsLimpia,
      criteriosExtintor: datos.criteriosExtintor || undefined,
      infoExtintor: datos.infoExtintor || undefined,
      elementosBotiquin: datos.elementosBotiquin || undefined,
      elementosCamilla: datos.elementosCamilla || undefined,
      elementosKit: datos.elementosKit || undefined,
      verificacionesKit: datos.verificacionesKit || undefined,
    };
  } catch {
    console.error("Error parseando datos detallados de observaciones");
    return { observacionesLimpias: obs };
  }
}

// Criterios por categoría
function getCriteriosCategoria(cat: string): { key: keyof DetalleEquipo; label: string }[] {
  const base: { key: keyof DetalleEquipo; label: string }[] = [
    { key: "estadoGeneral", label: "Estado General" },
    { key: "senalizacion", label: "Señalización" },
    { key: "accesibilidad", label: "Accesibilidad" },
  ];

  switch (cat) {
    case "Extintor":
      return [
        ...base,
        { key: "presionManometro", label: "Presión Manómetro" },
        { key: "manguera", label: "Manguera" },
        { key: "pinSeguridad", label: "Pin Seguridad" },
        { key: "soporteBase", label: "Soporte/Base" },
      ];
    case "Kit Derrames":
      return [
        ...base,
        { key: "completitud", label: "Completitud Elementos" },
        { key: "estadoContenedor", label: "Estado Contenedor" },
      ];
    case "Botiquin":
    case "Botiquín":
      return [
        ...base,
        { key: "completitud", label: "Completitud Elementos" },
        { key: "estadoContenedor", label: "Estado Contenedor" },
      ];
    case "Camilla":
      return [
        ...base,
        { key: "estructura", label: "Estructura" },
        { key: "correas", label: "Correas/Arnés" },
      ];
    default:
      return base;
  }
}

// Orden de categorías
const CATEGORIA_ORDER = ["Extintor", "Botiquin", "Botiquín", "Kit Derrames", "Camilla"];

function sortCategorias(categorias: string[]): string[] {
  return categorias.sort((a, b) => {
    const idxA = CATEGORIA_ORDER.indexOf(a);
    const idxB = CATEGORIA_ORDER.indexOf(b);
    if (idxA === -1 && idxB === -1) return a.localeCompare(b);
    if (idxA === -1) return 1;
    if (idxB === -1) return -1;
    return idxA - idxB;
  });
}

// Helpers para identificar tipo real de responsable por ID de firma
function parseIdFirma(idFirma: string): { tipoReal: "AREA" | "SST" | "COPASST"; areaSlug: string | null } {
  if (!idFirma) return { tipoReal: "SST", areaSlug: null };
  const matchArea = idFirma.match(/-AREA-(.+)$/);
  if (matchArea) return { tipoReal: "AREA", areaSlug: matchArea[1] };
  if (idFirma.includes("-COPASST-")) return { tipoReal: "COPASST", areaSlug: null };
  if (idFirma.includes("-SST-")) return { tipoReal: "SST", areaSlug: null };
  return { tipoReal: "SST", areaSlug: null };
}

function areaToSlug(area: string): string {
  return area.replace(/\s+/g, "");
}

// ══════════════════════════════════════════════════════════
// Formato FT-SST-065 — estándar PRC-SST-001 v02
// ══════════════════════════════════════════════════════════
const FORMATO = FORMATOS.INSPECCION_EQUIPOS_EMERGENCIA;
const TOTAL_COLS = 12;
const TAM = 8; // cuerpo de las tablas: doce columnas en una hoja horizontal

/**
 * Resultado desfavorable: se resalta en negrita (§7.1 no admite rojos ni
 * amarillos). Los criterios detallados del extintor llegan abreviados (B/R/M).
 */
function esDesfavorable(valor: string): boolean {
  const v = valor.trim().toLowerCase();
  return ["malo", "m", "regular", "r", "no", "no cumple", "faltante", "vencido"].includes(v);
}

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

/** Rótulo de un bloque (categoría, equipo): negrita Navy sobre #F0F4F9. */
function filaRotulo(
  ws: ExcelJS.Worksheet,
  fila: number,
  texto: string,
  horizontal: "left" | "center" = "left"
): void {
  const cell = celdaRango(ws, fila, 1, TOTAL_COLS, texto, (c) => estiloEtiqueta(c, { tamano: 9 }));
  cell.alignment = { vertical: "middle", horizontal, wrapText: true };
}

/** Encabezado de una tabla con columnas combinadas. */
function encabezadoTramos(
  ws: ExcelJS.Worksheet,
  fila: number,
  titulos: string[],
  tramos: number[][]
): void {
  titulos.forEach((t, i) => {
    celdaRango(ws, fila, tramos[i][0], tramos[i][1], t, (c) => estiloEncabezado(c, { tamano: TAM }));
  });
  ws.getRow(fila).height = 18;
}

/** Fila de datos con columnas combinadas; la columna `colEstado` se resalta. */
function filaTramos(
  ws: ExcelJS.Worksheet,
  fila: number,
  valores: string[],
  tramos: number[][],
  indice: number,
  colEstado: number
): void {
  valores.forEach((v, i) => {
    const desfavorable = i === colEstado && esDesfavorable(v);
    const cell = celdaRango(ws, fila, tramos[i][0], tramos[i][1], valorCelda(v), (c) =>
      estiloCelda(c, indice, {
        tamano: TAM,
        negrita: desfavorable,
        horizontal: i === 0 ? "left" : "center",
      })
    );
    cell.alignment = { ...cell.alignment, wrapText: true };
  });
  ws.getRow(fila).height = 16;
}

// ══════════════════════════════════════════════════════════
// Generar hoja de inspección con formato institucional
// ══════════════════════════════════════════════════════════
function generarHojaInspeccion(wb: ExcelJS.Workbook, insp: InspeccionCompleta) {
  const sheetName = insp.idInspeccion.substring(0, 31);
  const ws = wb.addWorksheet(sheetName);

  // Columnas: Área | Equipo | Categoría | criterios... | Vencimiento | Observaciones
  // Usamos hasta 12 columnas para cubrir todas las categorías
  ws.columns = [
    { width: 18 },  // A: Área
    { width: 24 },  // B: Equipo
    { width: 14 },  // C: Categoría
    { width: 12 },  // D: Estado General
    { width: 12 },  // E: Señalización
    { width: 12 },  // F: Accesibilidad
    { width: 14 },  // G: Criterio 4 (Presión / Completitud / Estructura)
    { width: 14 },  // H: Criterio 5 (Manguera / Contenedor / Correas)
    { width: 12 },  // I: Criterio 6 (Pin Seg.)
    { width: 12 },  // J: Criterio 7 (Soporte)
    { width: 14 },  // K: Vencimiento
    { width: 30 },  // L: Observaciones
  ];

  // ═══════════════════════════════════════════════════════
  // MEMBRETE INSTITUCIONAL
  // ═══════════════════════════════════════════════════════
  let row = aplicarMembrete(wb, ws, FORMATO, {
    logo: [1, 1],
    titulo: [2, 10],
    datos: [11, 12],
  });

  // ═══════════════════════════════════════════════════════
  // DATOS DE LA INSPECCIÓN
  // ═══════════════════════════════════════════════════════

  const responsableInsp = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "SST")
    || insp.responsables.find(r => r.tipo === "Responsable")
    || { nombre: insp.inspector, cargo: "", cedula: "" };
  const responsableCOPASST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "COPASST")
    || insp.responsables.find(r => r.tipo === "COPASST")
    || { nombre: "", cargo: "Integrante COPASST", cedula: "" };

  const par = (
    etiqueta: [number, number],
    valor: [number, number],
    textoEtiqueta: string,
    textoValor: string
  ) => {
    celdaRango(ws, row, etiqueta[0], etiqueta[1], textoEtiqueta, (c) => estiloEtiqueta(c, { tamano: 9 }));
    celdaRango(ws, row, valor[0], valor[1], valorCelda(textoValor), (c) => estiloValor(c, { tamano: 9 }));
  };

  par([1, 2], [3, 5], "CONSECUTIVO", insp.idInspeccion);
  par([6, 8], [9, 12], "ESTADO", insp.estado);
  ws.getRow(row).height = 20;
  row++;

  par([1, 2], [3, 5], "FECHA DE INSPECCIÓN", formatearFecha(insp.fecha));
  par([6, 8], [9, 12], "RESPONSABLE INSPECCIÓN", responsableInsp.nombre || insp.inspector);
  ws.getRow(row).height = 20;
  row++;

  par([1, 2], [3, 5], "RESPONSABLE COPASST", responsableCOPASST.nombre);
  par([6, 8], [9, 12], "CARGO", responsableInsp.cargo);
  ws.getRow(row).height = 20;
  row++;

  // Observaciones generales
  if (insp.observaciones) {
    par([1, 2], [3, 12], "OBSERVACIONES GENERALES", insp.observaciones);
    ws.getRow(row).height = 25;
    row++;
  }

  row++; // Espacio

  // ═══════════════════════════════════════════════════════
  // EQUIPOS AGRUPADOS POR ÁREA → CATEGORÍA
  // ═══════════════════════════════════════════════════════

  // Agrupar detalles por área
  const detallesPorArea: Record<string, DetalleEquipo[]> = {};
  insp.detalles.forEach((det) => {
    const area = det.area || "Sin Área";
    if (!detallesPorArea[area]) detallesPorArea[area] = [];
    detallesPorArea[area].push(det);
  });

  const areas = Object.keys(detallesPorArea).sort();

  // Identificar responsables globales (SST y COPASST)
  const respGlobalSST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "SST")
    || insp.responsables.find(r => r.tipo === "Responsable" && !r.idFirma?.includes("-AREA-"));
  const respGlobalCOPASST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "COPASST")
    || insp.responsables.find(r => r.tipo === "COPASST");

  areas.forEach((area) => {
    const detArea = detallesPorArea[area];

    // ── TÍTULO DE ÁREA ──
    bandaEncabezado(
      ws,
      row,
      1,
      TOTAL_COLS,
      `ÁREA: ${area.toUpperCase()} · ${detArea.length} ${detArea.length === 1 ? "equipo" : "equipos"}`,
      { alto: 24 }
    );
    row++;

    // Agrupar por categoría dentro del área
    const detallesPorCategoria: Record<string, DetalleEquipo[]> = {};
    detArea.forEach((det) => {
      const cat = det.categoria || "Otro";
      if (!detallesPorCategoria[cat]) detallesPorCategoria[cat] = [];
      detallesPorCategoria[cat].push(det);
    });

    const categorias = sortCategorias(Object.keys(detallesPorCategoria));

    categorias.forEach((categoria) => {
    const detalles = detallesPorCategoria[categoria];
    const criterios = getCriteriosCategoria(categoria);

    // Título de categoría
    filaRotulo(ws, row, `${categoria.toUpperCase()} (${detalles.length})`, "center");
    ws.getRow(row).height = 20;
    row++;

    // Encabezados de columna. Las columnas de criterio que la categoría no
    // usa llevan «—»: no aplican.
    const headers = ["Área", "Equipo", ...criterios.map(c => c.label), "Vencimiento", "Observaciones"];
    while (headers.length < TOTAL_COLS) {
      headers.splice(headers.length - 2, 0, "—"); // Insert before Vencimiento
    }

    headers.forEach((h, idx) => {
      ws.getCell(row, idx + 1).value = h;
    });
    filaEncabezado(ws, row, 1, TOTAL_COLS, { alto: 22, tamano: TAM });
    row++;

    // Filas de datos
    detalles.forEach((det, detIdx) => {
      const obsLimpia = det.observacionesLimpias;

      const rowData: string[] = [
        det.area,
        det.equipoNombre || det.equipoCodigo || det.idDetalle,
      ];

      // Agregar valores de criterios
      criterios.forEach((c) => {
        const rawVal = det[c.key];
        const val = typeof rawVal === "string" ? rawVal : "";
        rowData.push(val);
      });

      // Pad con vacíos para criterios faltantes
      while (rowData.length < 10) {
        rowData.push("");
      }

      rowData.push(formatearFecha(det.fechaVencimiento));
      rowData.push(obsLimpia);

      // Escribir fila
      rowData.forEach((val, idx) => {
        const cell = ws.getCell(row, idx + 1);
        cell.value = valorCelda(val);
        const esCriterio = idx >= 2 && idx < rowData.length - 2;
        estiloCelda(cell, detIdx, {
          tamano: TAM,
          horizontal: idx <= 1 || idx === rowData.length - 1 ? "left" : "center",
          negrita: esCriterio && esDesfavorable(val),
        });
      });

      ws.getRow(row).height = obsLimpia.length > 40 ? 32 : 18;
      row++;
    });

    // ═══════════════════════════════════════════════════════
    // DETALLE ESPECÍFICO POR EQUIPO (datos de ---DATOS_DETALLADOS---)
    // ═══════════════════════════════════════════════════════
    const detallesConDatos = detalles.filter(
      (d) => d.criteriosExtintor || d.infoExtintor || d.elementosBotiquin || d.elementosCamilla || d.elementosKit || d.verificacionesKit
    );

    if (detallesConDatos.length > 0) {
      row++;
      tituloSeccion(ws, row, 1, TOTAL_COLS, `Detalle específico — ${categoria}`);
      row++;

      detallesConDatos.forEach((det) => {
        const nombreEquipo = det.equipoNombre || det.equipoCodigo || det.idDetalle;

        // ── EXTINTOR ──
        if (det.criteriosExtintor || det.infoExtintor) {
          // Info snapshot del extintor
          if (det.infoExtintor) {
            const infoText = [
              `${nombreEquipo}`,
              det.infoExtintor.claseAgente ? `Clase/Agente: ${det.infoExtintor.claseAgente}` : null,
              det.infoExtintor.tipoExtintor ? `Tipo: ${det.infoExtintor.tipoExtintor}` : null,
              det.infoExtintor.capacidad ? `Capacidad: ${det.infoExtintor.capacidad}` : null,
              det.infoExtintor.fechaProximaRecarga ? `Próxima recarga: ${formatearFecha(det.infoExtintor.fechaProximaRecarga)}` : null,
            ].filter(Boolean).join("   ·   ");
            filaRotulo(ws, row, infoText);
            ws.getRow(row).height = 18;
            row++;
          } else {
            filaRotulo(ws, row, nombreEquipo);
            ws.getRow(row).height = 16;
            row++;
          }

          // Tabla de criterios detallados del extintor
          if (det.criteriosExtintor) {
            const tramos = [[1, 6], [7, 12]];
            encabezadoTramos(ws, row, ["Criterio", "Estado"], tramos);
            row++;

            Object.entries(det.criteriosExtintor).forEach(([nombre, val], cIdx) => {
              filaTramos(ws, row, [nombre, val?.estado || ""], tramos, cIdx, 1);
              row++;
            });

            if (det.observacionesLimpias) {
              celdaRango(ws, row, 1, 6, "Observaciones", (c) => estiloEtiqueta(c, { tamano: TAM }));
              celdaRango(ws, row, 7, 12, det.observacionesLimpias, (c) => estiloValor(c, { tamano: TAM }));
              ws.getRow(row).height = 20;
              row++;
            }
            row++; // Espacio
          }
        }

        // ── BOTIQUÍN ──
        if (det.elementosBotiquin) {
          filaRotulo(ws, row, nombreEquipo);
          ws.getRow(row).height = 16;
          row++;

          const tramos = [[1, 3], [4, 6], [7, 9], [10, 12]];
          encabezadoTramos(ws, row, ["Elemento", "Estado", "Cantidad", "Vencimiento"], tramos);
          row++;

          Object.entries(det.elementosBotiquin).forEach(([nombre, val], eIdx) => {
            filaTramos(
              ws,
              row,
              [nombre, val?.estado || "", val?.cantidad || "", formatearFecha(val?.fechaVencimiento)],
              tramos,
              eIdx,
              1
            );
            row++;
          });
          row++; // Espacio
        }

        // ── CAMILLA ──
        if (det.elementosCamilla) {
          filaRotulo(ws, row, nombreEquipo);
          ws.getRow(row).height = 16;
          row++;

          const tramos = [[1, 6], [7, 12]];
          encabezadoTramos(ws, row, ["Elemento", "Estado"], tramos);
          row++;

          Object.entries(det.elementosCamilla).forEach(([nombre, val], eIdx) => {
            filaTramos(ws, row, [nombre, val?.estado || ""], tramos, eIdx, 1);
            row++;
          });
          row++; // Espacio
        }

        // ── KIT DERRAMES ──
        if (det.elementosKit) {
          filaRotulo(ws, row, nombreEquipo);
          ws.getRow(row).height = 16;
          row++;

          const tramos = [[1, 3], [4, 6], [7, 9], [10, 12]];
          encabezadoTramos(ws, row, ["Elemento", "Estado", "Cantidad", "Vencimiento"], tramos);
          row++;

          Object.entries(det.elementosKit).forEach(([nombre, val], eIdx) => {
            filaTramos(
              ws,
              row,
              [nombre, val?.estado || "", val?.cantidad || "", formatearFecha(val?.fechaVencimiento)],
              tramos,
              eIdx,
              1
            );
            row++;
          });

          // Verificaciones generales del kit
          if (det.verificacionesKit) {
            filaRotulo(ws, row, "VERIFICACIONES GENERALES DEL KIT", "center");
            ws.getRow(row).height = 18;
            row++;

            const tramosV = [[1, 8], [9, 12]];
            encabezadoTramos(ws, row, ["Criterio", "Cumple"], tramosV);
            row++;

            Object.entries(det.verificacionesKit).forEach(([nombre, val], vIdx) => {
              const cumple = val?.respuesta === true ? "Sí" : val?.respuesta === false ? "No" : "";
              filaTramos(ws, row, [nombre, cumple], tramosV, vIdx, 1);
              row++;
            });
          }
          row++; // Espacio
        }
      }); // end detallesConDatos.forEach
    } // end if detallesConDatos

    row++; // Espacio entre categorías
    });

    // ═══════════════════════════════════════════════════════
    // FIRMAS DEL ÁREA
    // ═══════════════════════════════════════════════════════

    // Buscar responsable del área por ID de firma
    const respArea = insp.responsables.find(r => {
      const parsed = parseIdFirma(r.idFirma);
      return parsed.tipoReal === "AREA" && parsed.areaSlug === areaToSlug(area);
    });

    bandaEncabezado(ws, row, 1, TOTAL_COLS, `RESPONSABLES Y FIRMAS — ${area.toUpperCase()}`);
    row++;

    const firmaBoxes = [
      {
        titulo: "FIRMA RESPONSABLE DE ÁREA",
        nombre: respArea?.nombre || "",
        cargo: respArea?.cargo || "Responsable de Área",
        cedula: respArea?.cedula || "",
      },
      {
        titulo: "FIRMA RESPONSABLE SST",
        nombre: respGlobalSST?.nombre || insp.inspector,
        cargo: respGlobalSST?.cargo || "Responsable SST",
        cedula: respGlobalSST?.cedula || "",
      },
      {
        titulo: "FIRMA RESPONSABLE COPASST",
        nombre: respGlobalCOPASST?.nombre || "",
        cargo: respGlobalCOPASST?.cargo || "Integrante COPASST",
        cedula: respGlobalCOPASST?.cedula || "",
      },
    ];

    const lineaGris: Partial<ExcelJS.Border> = { style: "thin", color: { argb: ARGB.GRIS_CLARO } };

    // Espacios para firmas (3 bloques de 4 columnas), en blanco para firmar
    firmaBoxes.forEach((_, idx) => {
      const colStart = idx * 4 + 1;
      const colEnd = colStart + 3;
      ws.mergeCells(row, colStart, row + 2, colEnd);
      for (let r2 = row; r2 <= row + 2; r2++) {
        for (let c = colStart; c <= colEnd; c++) {
          ws.getCell(r2, c).border = {
            top: r2 === row ? lineaGris : undefined,
            left: c === colStart ? lineaGris : undefined,
            right: c === colEnd ? lineaGris : undefined,
          };
        }
      }
    });
    ws.getRow(row).height = 40;
    row += 3;

    // Rol, nombre y cargo bajo cada espacio de firma
    const lineas: ((fb: (typeof firmaBoxes)[number]) => { texto: string; fuente: Partial<ExcelJS.Font> })[] = [
      (fb) => ({ texto: fb.titulo, fuente: { name: FUENTE, size: 8, bold: true, color: { argb: ARGB.NEGRO } } }),
      (fb) => ({ texto: String(valorCelda(fb.nombre)), fuente: { name: FUENTE, size: 8, color: { argb: ARGB.GRIS_AUXILIAR } } }),
      (fb) => ({
        texto: `${fb.cargo}${fb.cedula ? ` — C.C. ${fb.cedula}` : ""}`,
        fuente: { name: FUENTE, size: 7, color: { argb: ARGB.GRIS_AUXILIAR } },
      }),
    ];
    lineas.forEach((linea, li) => {
      const ultima = li === lineas.length - 1;
      firmaBoxes.forEach((fb, idx) => {
        const colStart = idx * 4 + 1;
        const colEnd = colStart + 3;
        ws.mergeCells(row, colStart, row, colEnd);
        const { texto, fuente } = linea(fb);
        const cell = ws.getCell(row, colStart);
        cell.value = texto;
        cell.font = fuente;
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        for (let c = colStart; c <= colEnd; c++) {
          ws.getCell(row, c).border = {
            top: li === 0 ? { style: "thin", color: { argb: ARGB.GRIS_AUXILIAR } } : undefined,
            left: c === colStart ? lineaGris : undefined,
            right: c === colEnd ? lineaGris : undefined,
            bottom: ultima ? lineaGris : undefined,
          };
        }
      });
      ws.getRow(row).height = li === 0 ? 16 : 14;
      row++;
    });

    row += 2; // Espacio entre áreas
  });

  // ── Impresión: A4 horizontal, membrete en cada hoja ──
  configurarHoja(ws, { orientacion: "landscape", papel: "a4", filasRepetir: filasMembrete() });
  ws.pageSetup.printArea = `A1:L${Math.max(row - 1, 1)}`;
}

// ══════════════════════════════════════════════════════════
// POST /api/inspecciones-equipos/exportar
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion } = await request.json();

    const {
      inspEquiposFields,
      detalleEquiposFields,
      respEquiposFields,
      equiposFields,
    } = airtableSGSSTConfig;

    // ── 1. Obtener inspección(es) ───────────────────────
    const url = getSGSSTUrl(airtableSGSSTConfig.inspEquiposTableId);
    const extraParams: Record<string, string> = {
      [`sort[0][field]`]: inspEquiposFields.FECHA,
      [`sort[0][direction]`]: "desc",
    };

    if (idInspeccion) {
      extraParams.filterByFormula = `{${inspEquiposFields.ID}} = '${idInspeccion}'`;
    }

    const cabeceraRecords = await fetchAllRecords(url, getSGSSTHeaders(), extraParams);

    if (cabeceraRecords.length === 0) {
      return NextResponse.json(
        { success: false, message: "No hay inspecciones para exportar" },
        { status: 400 }
      );
    }

    // ── 2. Obtener todos los detalles ───────────────────
    const detalleUrl = getSGSSTUrl(airtableSGSSTConfig.detalleEquiposTableId);
    const detalleRecords = await fetchAllRecords(detalleUrl, getSGSSTHeaders());

    // Resolver nombres de equipos
    const equipoIds = detalleRecords
      .map((r) => {
        const links = r.fields[detalleEquiposFields.EQUIPO_LINK] as string[] | undefined;
        return links?.[0];
      })
      .filter(Boolean) as string[];

    const equipoNames: Record<string, { nombre: string; codigo: string }> = {};
    const uniqueEquipoIds = [...new Set(equipoIds)];

    for (let i = 0; i < uniqueEquipoIds.length; i += 10) {
      const batch = uniqueEquipoIds.slice(i, i + 10);
      const formula = `OR(${batch.map((eid) => `RECORD_ID()='${eid}'`).join(",")})`;
      const eqParams = new URLSearchParams({
        filterByFormula: formula,
        returnFieldsByFieldId: "true",
      });

      const eqRes = await fetch(
        `${getSGSSTUrl(airtableSGSSTConfig.equiposTableId)}?${eqParams.toString()}`,
        { headers: getSGSSTHeaders(), cache: "no-store" }
      );

      if (eqRes.ok) {
        const eqData: AirtableResponse = await eqRes.json();
        eqData.records.forEach((r) => {
          equipoNames[r.id] = {
            nombre: (r.fields[equiposFields.NOMBRE] as string) || "",
            codigo: (r.fields[equiposFields.CODIGO] as string) || "",
          };
        });
      }
    }

    // Mapear detalles por inspección recordId
    const detallesMap: Record<string, DetalleEquipo[]> = {};
    detalleRecords.forEach((r) => {
      const links = r.fields[detalleEquiposFields.INSPECCION_LINK] as string[] || [];
      const equipoLink = (r.fields[detalleEquiposFields.EQUIPO_LINK] as string[])?.[0];
      const equipoInfo = equipoLink ? equipoNames[equipoLink] : undefined;

      links.forEach((inspId) => {
        if (!detallesMap[inspId]) detallesMap[inspId] = [];

        const obsRaw = (r.fields[detalleEquiposFields.OBSERVACIONES] as string) || "";
        const parsed = parseObservacionesDetalladas(obsRaw);

        detallesMap[inspId].push({
          id: r.id,
          inspeccionRecordId: inspId,
          idDetalle: (r.fields[detalleEquiposFields.ID] as string) || "",
          categoria: (r.fields[detalleEquiposFields.CATEGORIA] as string) || "",
          area: (r.fields[detalleEquiposFields.AREA] as string) || "",
          equipoNombre: equipoInfo?.nombre || "",
          equipoCodigo: equipoInfo?.codigo || "",
          estadoGeneral: (r.fields[detalleEquiposFields.ESTADO_GENERAL] as string) || "",
          senalizacion: (r.fields[detalleEquiposFields.SENALIZACION] as string) || "",
          accesibilidad: (r.fields[detalleEquiposFields.ACCESIBILIDAD] as string) || "",
          presionManometro: (r.fields[detalleEquiposFields.PRESION_MANOMETRO] as string) || "",
          manguera: (r.fields[detalleEquiposFields.MANGUERA] as string) || "",
          pinSeguridad: (r.fields[detalleEquiposFields.PIN_SEGURIDAD] as string) || "",
          soporteBase: (r.fields[detalleEquiposFields.SOPORTE_BASE] as string) || "",
          completitud: (r.fields[detalleEquiposFields.COMPLETITUD] as string) || "",
          estadoContenedor: (r.fields[detalleEquiposFields.ESTADO_CONTENEDOR] as string) || "",
          estructura: (r.fields[detalleEquiposFields.ESTRUCTURA] as string) || "",
          correas: (r.fields[detalleEquiposFields.CORREAS] as string) || "",
          fechaVencimiento: (r.fields[detalleEquiposFields.FECHA_VENCIMIENTO] as string) || "",
          observaciones: obsRaw,
          observacionesLimpias: parsed.observacionesLimpias,
          criteriosExtintor: parsed.criteriosExtintor,
          infoExtintor: parsed.infoExtintor,
          elementosBotiquin: parsed.elementosBotiquin,
          elementosCamilla: parsed.elementosCamilla,
          elementosKit: parsed.elementosKit,
          verificacionesKit: parsed.verificacionesKit,
        });
      });
    });

    // ── 3. Obtener responsables ─────────────────────────
    const respUrl = getSGSSTUrl(airtableSGSSTConfig.respEquiposTableId);
    const respRecords = await fetchAllRecords(respUrl, getSGSSTHeaders());

    const responsablesMap: Record<string, Responsable[]> = {};
    respRecords.forEach((r) => {
      const links = r.fields[respEquiposFields.INSPECCION_LINK] as string[] || [];
      links.forEach((inspId) => {
        if (!responsablesMap[inspId]) responsablesMap[inspId] = [];
        responsablesMap[inspId].push({
          id: r.id,
          inspeccionRecordId: inspId,
          idFirma: (r.fields[respEquiposFields.ID_FIRMA] as string) || "",
          tipo: (r.fields[respEquiposFields.TIPO] as string) || "",
          nombre: (r.fields[respEquiposFields.NOMBRE] as string) || "",
          cedula: (r.fields[respEquiposFields.CEDULA] as string) || "",
          cargo: (r.fields[respEquiposFields.CARGO] as string) || "",
          fechaFirma: (r.fields[respEquiposFields.FECHA_FIRMA] as string) || "",
        });
      });
    });

    // ── 4. Construir inspecciones completas ─────────────
    const inspecciones: InspeccionCompleta[] = cabeceraRecords.map((r) => ({
      recordId: r.id,
      idInspeccion: (r.fields[inspEquiposFields.ID] as string) || "",
      fecha: (r.fields[inspEquiposFields.FECHA] as string) || "",
      inspector: (r.fields[inspEquiposFields.INSPECTOR] as string) || "",
      estado: (r.fields[inspEquiposFields.ESTADO] as string) || "",
      observaciones: (r.fields[inspEquiposFields.OBSERVACIONES] as string) || "",
      detalles: detallesMap[r.id] || [],
      responsables: responsablesMap[r.id] || [],
    }));

    // ── 5. Generar Excel ────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Sirius SG-SST";
    wb.created = new Date();

    inspecciones.forEach((insp) => {
      generarHojaInspeccion(wb, insp);
    });

    const buffer = await wb.xlsx.writeBuffer();
    const filename = nombreArchivo(
      FORMATO,
      "xlsx",
      idInspeccion || `CONSOLIDADO_${new Date().toISOString().split("T")[0]}`
    );

    return new Response(buffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-equipos/exportar:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
