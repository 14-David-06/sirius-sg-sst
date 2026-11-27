import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { jsPDF } from "jspdf";
import autoTable, { type CellInput, type Styles } from "jspdf-autotable";
import {
  airtableSGSSTConfig,
  getSGSSTUrl,
  getSGSSTHeaders,
} from "@/infrastructure/config/airtableSGSST";
import { RGB, SIN_DATO_PDF, formatearFecha } from "@/lib/documentos/estandar";
import { FORMATOS, nombreArchivo, type FormatoControlado } from "@/lib/documentos/listadoMaestro";
import {
  Y_CONTENIDO,
  anchoContenido,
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
  firmaHash?: string;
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
// Mapeo de categoría → formato oficial
// ══════════════════════════════════════════════════════════
// Códigos del Listado Maestro: src/lib/documentos/listadoMaestro.ts
const FORMATO_POR_CATEGORIA: Record<string, FormatoControlado> = {
  "Extintor":     FORMATOS.INSPECCION_EXTINTOR_GENERAL,
  "Botiquin":     FORMATOS.INSPECCION_BOTIQUIN_GENERAL,
  "Camilla":      FORMATOS.INSPECCION_CAMILLA_GENERAL,
  "Kit Derrames": FORMATOS.INSPECCION_KIT_DERRAMES_GENERAL,
};
const FORMATO_DEFAULT: FormatoControlado = FORMATOS.INSPECCION_EQUIPOS_EMERGENCIA;

function normalizarCategoria(cat: string): string {
  return cat === "Botiquín" ? "Botiquin" : cat;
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
// Nombres oficiales del formato para las claves guardadas en el JSON
// (mismos textos que el formulario de captura en dashboard/inspecciones-equipos)
// ══════════════════════════════════════════════════════════
const NOMBRES_ELEMENTOS: Record<string, string> = {
  // Extintor
  presion: "Presión",
  selloGarantia: "Sello de Garantía",
  manometro: "Manómetro",
  estadoCilindro: "Estado del Cilindro",
  manija: "Manija",
  boquillaManguera: "Boquilla o Manguera",
  anilloSeguridad: "Anillo de Seguridad",
  pinSeguridad: "Pin de Seguridad",
  pintura: "Pintura",
  tarjetaInspeccion: "Tarjeta de Inspección",
  // Botiquín
  gasas: "Gasas",
  esparadrapo: "Esparadrapo",
  bajalenguas: "Bajalenguas",
  guantesLatex: "Guantes de látex",
  aplicadores: "Aplicadores o copitos",
  vendaElastica2x5: "Venda elástica 2X5 Yardas",
  vendaElastica3x5: "Venda elástica 3X5 Yardas",
  vendaElastica5x5: "Venda elástica 5X5 Yardas",
  vendaAlgodon3x5: "Venda de algodón 3X5 Yardas",
  vendaAlgodon5x5: "Venda de algodón 5X5 Yardas",
  yodopovidona: "Yodopovidona (Jabón quirúrgico)",
  solucionSalina: "Solución salina 250 cc ó 500 cc",
  tapabocas: "Tapabocas",
  alcoholAntiseptico: "Alcohol antiséptico frasco por 275 ml",
  curas: "Curas",
  jeringa5ml: "Jeringa de 5 ml",
  tijerasTrauma: "Tijeras de Trauma",
  parcheOcular: "Parche Ocular",
  termometro: "Termómetro",
  libreta: "Libreta",
  lapicero: "Lapicero",
  manualEmergencia: "Manual de emergencia",
  // Camilla
  estadoPasta: "Estado de la Pasta",
  correasSeguridad: "Correas de Seguridad",
  sujetadoresCargue: "Sujetadores para Cargue",
  crucetasSeguridad: "Crucetas de Seguridad",
  inmovilizadorSuperior: "Estado de Inmovilizador Superior",
  inmovilizadorInferior: "Estado de Inmovilizador Inferior",
  estadoGeneralCamilla: "Estado General de la Camilla",
  // Kit de derrames
  panosAbsorventes: "Paños Absorbentes",
  barreraAbsorvente: "Barrera Absorbente",
  trajeDesechable: "Traje Desechable",
  bolsaRoja: "Bolsa Roja para Recoger Residuos Contaminados",
  palaPlastica: "Pala Plástica",
  espatulaPlastica: "Espátula Plástica",
  guantesNitrilo: "Guantes de Nitrilo",
  gafasSeguridad: "Gafas Transparentes de Seguridad",
  cintaPeligro: "Cinta de Peligro",
  martilloGoma: "Martillo de Goma",
  recogedorMano: "Recogedor de Mano Plástico",
  respiradorN95: "Respirador un Cartucho o Tapabocas N-95",
  linternaRecargable: "Linterna Recargable",
  bolsaGranulado: "Bolsa Granulado Absorbente",
  masillaEpoxica: "Masilla Epóxica",
  desengrasante: "Desengrasante Biodegradable",
  chalecoReflectivo: "Chaleco Reflectivo",
  conos: "Conos",
  // Verificaciones del kit
  conoceProcedimiento: "¿El responsable del kit control de derrame conoce el procedimiento para usarlo?",
  lugarAdecuado: "¿El kit se encuentra almacenado en un lugar seco y protegido de agentes contaminantes?",
  rotulado: "¿La caneca o morral donde se guarda el kit se encuentra rotulado o señalizado?",
};

function nombreElemento(clave: string): string {
  return NOMBRES_ELEMENTOS[clave] ?? clave;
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
        { key: "presionManometro", label: "Presión" },
        { key: "manguera", label: "Manguera" },
        { key: "pinSeguridad", label: "Pin Seg." },
        { key: "soporteBase", label: "Soporte" },
      ];
    case "Kit Derrames":
      return [
        ...base,
        { key: "completitud", label: "Completitud" },
        { key: "estadoContenedor", label: "Contenedor" },
      ];
    case "Botiquin":
    case "Botiquín":
      return [
        ...base,
        { key: "completitud", label: "Completitud" },
        { key: "estadoContenedor", label: "Contenedor" },
      ];
    case "Camilla":
      return [
        ...base,
        { key: "estructura", label: "Estructura" },
        { key: "correas", label: "Correas" },
      ];
    default:
      return base;
  }
}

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
// Generar PDF de inspección (PRC-SST-001 v02)
// ══════════════════════════════════════════════════════════

/** Formato oficial: el de la categoría exportada o el general FT-SST-065. */
function formatoDeCategoria(categoria?: string): FormatoControlado {
  return categoria
    ? (FORMATO_POR_CATEGORIA[normalizarCategoria(categoria)] ?? FORMATO_DEFAULT)
    : FORMATO_DEFAULT;
}

/** Estados que el formato resalta como hallazgo. */
function esDesfavorable(valor: string): boolean {
  // En el JSON detallado los estados van abreviados: M = malo, NT = no tiene.
  return ["Malo", "M", "NT", "No", "No cumple", "No Cumple", "Vencido"].includes(valor);
}

/** Subtítulo de un equipo dentro del detalle específico. */
function subtituloEquipo(doc: jsPDF, texto: string, y: number): number {
  y = asegurarEspacio(doc, y, 18);
  return parrafo(doc, texto, y, { estilo: "bold", tamano: 8.5, color: RGB.NEGRO });
}

function generarPDFInspeccion(
  insp: InspeccionCompleta,
  categoriaFiltro?: string,
): Buffer {
  // Filtrar detalles por categoría si se especifica
  const detallesFiltrados = categoriaFiltro
    ? insp.detalles.filter(
        (d) => normalizarCategoria(d.categoria) === normalizarCategoria(categoriaFiltro),
      )
    : insp.detalles;
  const insp_ = categoriaFiltro ? { ...insp, detalles: detallesFiltrados } : insp;

  const formato = formatoDeCategoria(categoriaFiltro);

  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "letter",
    compress: true,
  });
  const contentWidth = anchoContenido(doc);
  let y = Y_CONTENIDO;

  // ── Datos de la inspección ────────────────────────────
  const responsableInsp = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "SST")
    || insp.responsables.find(r => r.tipo === "Responsable");
  const responsableCOPASST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "COPASST")
    || insp.responsables.find(r => r.tipo === "COPASST");

  y = tablaDatos(
    doc,
    [
      ["Consecutivo", insp.idInspeccion],
      ["Fecha de inspección", formatearFecha(insp.fecha)],
      ["Resp. inspección", responsableInsp?.nombre || insp.inspector],
      ["Cargo", responsableInsp?.cargo],
      ["Resp. COPASST", responsableCOPASST?.nombre],
      ["Estado", insp.estado],
    ],
    y
  );
  y += 6;

  // ── Equipos agrupados por área → categoría ────────────
  const detallesPorArea: Record<string, DetalleEquipo[]> = {};
  insp_.detalles.forEach((det) => {
    const area = det.area || "Sin Área";
    if (!detallesPorArea[area]) detallesPorArea[area] = [];
    detallesPorArea[area].push(det);
  });

  const areas = Object.keys(detallesPorArea).sort();

  if (areas.length === 0) {
    y = parrafo(doc, "No se registraron equipos en esta inspección.", y, { estilo: "italic" });
  }

  // Identificar responsables globales
  const respGlobalSST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "SST")
    || insp.responsables.find(r => r.tipo === "Responsable" && !r.idFirma?.includes("-AREA-"));
  const respGlobalCOPASST = insp.responsables.find(r => parseIdFirma(r.idFirma).tipoReal === "COPASST")
    || insp.responsables.find(r => r.tipo === "COPASST");

  for (const area of areas) {
    const detArea = detallesPorArea[area];

    y = asegurarEspacio(doc, y, 40);
    y = tituloSeccion(
      doc,
      `Área: ${area} · ${detArea.length} ${detArea.length === 1 ? "equipo" : "equipos"}`,
      y
    );

    // Agrupar por categoría dentro del área
    const detallesPorCategoria: Record<string, DetalleEquipo[]> = {};
    detArea.forEach((det) => {
      const cat = det.categoria || "Otro";
      if (!detallesPorCategoria[cat]) detallesPorCategoria[cat] = [];
      detallesPorCategoria[cat].push(det);
    });

    for (const categoria of sortCategorias(Object.keys(detallesPorCategoria))) {
      const detalles = detallesPorCategoria[categoria];
      const criterios = getCriteriosCategoria(categoria);

      // La franja y al menos una fila de la tabla van juntas.
      y = asegurarEspacio(doc, y, 26);
      y = bandaEncabezado(doc, `${categoria.toUpperCase()} · ${detalles.length}`, y);

      // Anchos de columna
      const numCriterios = criterios.length;
      const areaWidth = 24;
      const equipoWidth = 38;
      const vencWidth = 22;
      const obsWidth = 32;
      const criterioWidth =
        (contentWidth - areaWidth - equipoWidth - vencWidth - obsWidth) / numCriterios;

      const columnStyles: Record<number, Partial<Styles>> = {
        0: { cellWidth: areaWidth },
        1: { cellWidth: equipoWidth },
      };
      criterios.forEach((_, idx) => {
        columnStyles[idx + 2] = { cellWidth: criterioWidth, halign: "center" };
      });
      columnStyles[numCriterios + 2] = { cellWidth: vencWidth, halign: "center" };
      columnStyles[numCriterios + 3] = { cellWidth: obsWidth };

      const base = opcionesTabla(doc, { tamano: 7 });
      autoTable(doc, {
        ...base,
        // Con siete criterios las columnas quedan angostas: el encabezado
        // baja medio punto y casi sin relleno lateral para no partir palabras.
        headStyles: { ...base.headStyles, fontSize: 6.5, cellPadding: { top: 1.6, bottom: 1.6, left: 0.6, right: 0.6 } },
        startY: y,
        head: [["Área", "Equipo", ...criterios.map((c) => c.label), "Venc.", "Observaciones"]],
        body: detalles.map((det) => [
          celdaPdf(det.area),
          celdaPdf(det.equipoNombre || det.equipoCodigo || det.idDetalle),
          ...criterios.map((c) => {
            const rawVal = det[c.key];
            const val = typeof rawVal === "string" ? rawVal : "";
            return { content: celdaPdf(val), styles: estiloResultado(esDesfavorable(val)) };
          }),
          formatearFecha(det.fechaVencimiento, SIN_DATO_PDF),
          celdaPdf(det.observacionesLimpias),
        ]),
        columnStyles,
      });
      y = finTabla(doc) + 5;

      // ── Detalle específico por equipo (---DATOS_DETALLADOS---) ──
      const detallesConDatos = detalles.filter(
        (d) => d.criteriosExtintor || d.infoExtintor || d.elementosBotiquin || d.elementosCamilla || d.elementosKit || d.verificacionesKit
      );

      if (detallesConDatos.length > 0) {
        y = asegurarEspacio(doc, y, 30);
        y = tituloSeccion(doc, `Detalle específico: ${categoria}`, y, { tamano: 9 });

        for (const det of detallesConDatos) {
          const nombreEquipo = det.equipoNombre || det.equipoCodigo || det.idDetalle;

          // ── Extintor ──
          if (det.criteriosExtintor || det.infoExtintor) {
            y = subtituloEquipo(doc, nombreEquipo, y);

            if (det.infoExtintor) {
              y = tablaDatos(
                doc,
                [
                  ["Clase / agente", det.infoExtintor.claseAgente],
                  ["Tipo", det.infoExtintor.tipoExtintor],
                  ["Capacidad", det.infoExtintor.capacidad],
                  ["Próxima recarga", formatearFecha(det.infoExtintor.fechaProximaRecarga, "")],
                ],
                y,
                { tamano: 7 }
              );
              y += 2;
            }

            const critEntries = det.criteriosExtintor ? Object.entries(det.criteriosExtintor) : [];
            if (critEntries.length > 0) {
              const critBody: CellInput[][] = critEntries.map(([nombre, val]) => {
                const estado = val?.estado || "";
                return [
                  textoPdf(nombreElemento(nombre)),
                  {
                    content: celdaPdf(estado),
                    styles: { halign: "center" as const, ...estiloResultado(esDesfavorable(estado)) },
                  },
                ];
              });
              // Observaciones del equipo como fila final
              if (det.observacionesLimpias) {
                critBody.push([
                  { content: "Observaciones", styles: { fontStyle: "bold" } },
                  celdaPdf(det.observacionesLimpias),
                ]);
              }

              autoTable(doc, {
                ...opcionesTabla(doc, { tamano: 7 }),
                startY: y,
                head: [["Criterio", "Estado"]],
                body: critBody,
                columnStyles: {
                  0: { cellWidth: contentWidth * 0.6 },
                  1: { cellWidth: contentWidth * 0.4, halign: "center" },
                },
              });
              y = finTabla(doc) + 4;
            }
          }

          // ── Botiquín y kit de derrames (elementos con cantidad y vencimiento) ──
          for (const elementos of [det.elementosBotiquin, det.elementosKit]) {
            if (!elementos) continue;
            y = subtituloEquipo(doc, nombreEquipo, y);
            const elemEntries = Object.entries(elementos);
            if (elemEntries.length === 0) continue;

            autoTable(doc, {
              ...opcionesTabla(doc, { tamano: 7 }),
              startY: y,
              head: [["Elemento", "Estado", "Cantidad", "Vencimiento"]],
              body: elemEntries.map(([nombre, val]) => {
                const estado = val?.estado || "";
                return [
                  textoPdf(nombreElemento(nombre)),
                  { content: celdaPdf(estado), styles: estiloResultado(esDesfavorable(estado)) },
                  celdaPdf(val?.cantidad),
                  formatearFecha(val?.fechaVencimiento, SIN_DATO_PDF),
                ];
              }),
              columnStyles: {
                0: { cellWidth: contentWidth * 0.35 },
                1: { cellWidth: contentWidth * 0.20, halign: "center" },
                2: { cellWidth: contentWidth * 0.20, halign: "center" },
                3: { cellWidth: contentWidth * 0.25, halign: "center" },
              },
            });
            y = finTabla(doc) + 4;
          }

          // ── Camilla ──
          if (det.elementosCamilla) {
            y = subtituloEquipo(doc, nombreEquipo, y);
            const elemEntries = Object.entries(det.elementosCamilla);
            if (elemEntries.length > 0) {
              autoTable(doc, {
                ...opcionesTabla(doc, { tamano: 7 }),
                startY: y,
                head: [["Elemento", "Estado"]],
                body: elemEntries.map(([nombre, val]) => {
                  const estado = val?.estado || "";
                  return [
                    textoPdf(nombreElemento(nombre)),
                    { content: celdaPdf(estado), styles: estiloResultado(esDesfavorable(estado)) },
                  ];
                }),
                columnStyles: {
                  0: { cellWidth: contentWidth * 0.6 },
                  1: { cellWidth: contentWidth * 0.4, halign: "center" },
                },
              });
              y = finTabla(doc) + 4;
            }
          }

          // ── Verificaciones generales del kit ──
          if (det.elementosKit && det.verificacionesKit) {
            y = asegurarEspacio(doc, y, 22);
            y = parrafo(doc, "Verificaciones generales del kit", y, { estilo: "bold", tamano: 8, color: RGB.NEGRO });
            autoTable(doc, {
              ...opcionesTabla(doc, { tamano: 7 }),
              startY: y,
              head: [["Criterio", "Cumple"]],
              body: Object.entries(det.verificacionesKit).map(([nombre, val]) => {
                const cumple = val?.respuesta === true ? "Sí" : val?.respuesta === false ? "No" : "";
                return [
                  textoPdf(nombreElemento(nombre)),
                  { content: celdaPdf(cumple), styles: estiloResultado(cumple === "No") },
                ];
              }),
              columnStyles: {
                0: { cellWidth: contentWidth * 0.7 },
                1: { cellWidth: contentWidth * 0.3, halign: "center" },
              },
            });
            y = finTabla(doc) + 4;
          }
        }
      }
      y += 2;
    }

    // ── Firmas del área ─────────────────────────────────
    const respArea = insp.responsables.find(r => {
      const parsed = parseIdFirma(r.idFirma);
      return parsed.tipoReal === "AREA" && parsed.areaSlug === areaToSlug(area);
    });

    y = asegurarEspacio(doc, y, 52);
    y = tituloSeccion(doc, `Responsables y firmas: ${area}`, y);
    y += 2;
    y = bloqueFirmas(
      doc,
      [
        {
          rol: "Responsable de área",
          nombre: respArea?.nombre,
          cargo: respArea?.cargo || "Responsable de Área",
          fecha: formatearFecha(respArea?.fechaFirma, "") || null,
          imagen: extractSignatureDataUrl(respArea?.firmaHash),
        },
        {
          rol: "Responsable SST",
          nombre: respGlobalSST?.nombre || insp.inspector,
          cargo: respGlobalSST?.cargo || "Responsable SST",
          fecha: formatearFecha(respGlobalSST?.fechaFirma, "") || null,
          imagen: extractSignatureDataUrl(respGlobalSST?.firmaHash),
        },
        {
          rol: "Responsable COPASST",
          nombre: respGlobalCOPASST?.nombre,
          cargo: respGlobalCOPASST?.cargo || "Integrante COPASST",
          fecha: formatearFecha(respGlobalCOPASST?.fechaFirma, "") || null,
          imagen: extractSignatureDataUrl(respGlobalCOPASST?.firmaHash),
        },
      ],
      y,
      { porFila: 3 }
    );
    y += 6;
  }

  // ── Observaciones generales ───────────────────────────
  y = tituloSeccion(doc, "Observaciones generales", y);
  parrafo(doc, insp.observaciones || "Sin observaciones.", y);

  aplicarMembreteYPie(doc, formato);
  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// POST /api/inspecciones-equipos/exportar-pdf
// ══════════════════════════════════════════════════════════
export async function POST(request: NextRequest) {
  try {
    const { idInspeccion, categoria } = await request.json();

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
          firmaHash: (r.fields[respEquiposFields.FIRMA] as string) || undefined,
        });
      });
    });

    // ── 4. Generar PDF ──────────────────────────────────
    // Generar un PDF por inspección; si es individual, uno solo; si son todos, el primero
    // (para exportar todos se usa Excel; PDF es para reporte individual)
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

    // Para exportación masiva, generar PDF multipágina
    const targetInsp = inspecciones[0];
    if (!targetInsp) {
      return NextResponse.json(
        { success: false, message: "No hay inspecciones para exportar" },
        { status: 400 }
      );
    }

    const pdfBuffer = generarPDFInspeccion(targetInsp, categoria || undefined);
    const filename = nombreArchivo(
      formatoDeCategoria(categoria || undefined),
      "pdf",
      targetInsp.idInspeccion || idInspeccion
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Error en POST /api/inspecciones-equipos/exportar-pdf:", error);
    return NextResponse.json(
      { success: false, message: "Error interno del servidor" },
      { status: 500 }
    );
  }
}
