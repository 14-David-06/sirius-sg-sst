// ══════════════════════════════════════════════════════════
// Formatos que genera la aplicación — espejo del Listado Maestro FT-SST-055
//
// PRC-SST-001 §6.7–6.8: el código, la versión y la fecha de cada formato los
// asigna el Responsable del SG-SST y quedan en el Listado Maestro. Este archivo
// es el único lugar de la app donde viven: cuando el Listado Maestro cambie una
// versión, se actualiza aquí y todos los PDF y Excel la toman.
//
// Reglas (PRC-SST-001 §8 y §4):
// - Código [TIPO]-[PROCESO]-[000], sin prefijo SIR
// - Versión de dos dígitos: 01, 02, 03…
// - Fecha DD/MM/AAAA
// - Un código pendiente se escribe FT-SST-XXX y debe asignarse antes de aprobar
//
// `fecha: null` significa que la app no tenía registrada la fecha de la versión:
// el membrete muestra «—» hasta que se confirme contra el FT-SST-055.
// ══════════════════════════════════════════════════════════

/** PRC-SST-001 §8.2 — Tabla 1, tipos documentales. */
export type TipoDocumental =
  | "Documento Clave"
  | "Política"
  | "Reglamento"
  | "Plan"
  | "Programa"
  | "Procedimiento"
  | "Matriz"
  | "Formato";

/** PRC-SST-001 §8.3 — Tabla 2, códigos de proceso. */
export type CodigoProceso = "SST" | "TH" | "PD" | "GA" | "LAB";

const NOMBRE_PROCESO: Record<CodigoProceso, string> = {
  SST: "SG-SST",
  TH: "Talento Humano",
  PD: "Producción y Operaciones",
  GA: "Gestión Ambiental",
  LAB: "Laboratorio de Microorganismos",
};

export interface FormatoControlado {
  /** `FT-SST-021`. `FT-SST-XXX` mientras el custodio no lo asigne. */
  codigo: string;
  tipo: TipoDocumental;
  proceso: CodigoProceso;
  /** Título completo, tal como va en negrita en el membrete. */
  titulo: string;
  /** Nombre corto para el archivo: `ASISTENCIA` → `FT-SST-021_ASISTENCIA_V01`. */
  nombreCorto: string;
  /** Dos dígitos: `01`, `02`… */
  version: string;
  /** Fecha de la versión, `DD/MM/AAAA`; `null` si está por confirmar. */
  fecha: string | null;
}

/** Primera línea del membrete: «Formato · SG-SST». */
export function lineaTipoProceso(f: FormatoControlado): string {
  return `${f.tipo} · ${NOMBRE_PROCESO[f.proceso]}`;
}

function ft(
  codigo: string,
  titulo: string,
  nombreCorto: string,
  version: string,
  fecha: string | null
): FormatoControlado {
  return { codigo, tipo: "Formato", proceso: "SST", titulo, nombreCorto, version, fecha };
}

export const FORMATOS = {
  // ── Capacitación ───────────────────────────────────────
  ASISTENCIA: ft("FT-SST-021", "Registro de Asistencia", "ASISTENCIA", "01", "02/10/2023"),
  INDUCCION: ft("FT-SST-025", "Constancia de Inducción y Reinducción", "INDUCCION", "01", "01/01/2026"),
  RESULTADO_EVALUACION: ft("FT-SST-XXX", "Resultado de Evaluación", "RESULTADO-EVALUACION", "01", null),
  INFORME_EVALUACIONES: ft("FT-SST-XXX", "Informe de Resultados de Evaluaciones", "INFORME-EVALUACIONES", "01", null),

  // ── EPP y dotación ─────────────────────────────────────
  ENTREGA_DOTACION: ft("FT-SST-023", "Entrega de Dotación", "ENTREGA-DOTACION", "01", null),
  ENTREGA_EPP: ft("FT-SST-029", "Entrega de Elementos de Protección Personal", "ENTREGA-EPP", "01", null),
  INSPECCION_EPP: ft("FT-SST-030", "Inspección de Condición de EPP", "INSPECCION-EPP", "01", null),

  // ── Inspecciones de áreas ──────────────────────────────
  INSPECCION_AREA_PIROLISIS: ft("FT-SST-060", "Inspección de Área: Planta de Pirólisis", "INSPECCION-PIROLISIS", "01", "02/02/2026"),
  INSPECCION_AREA_LABORATORIO: ft("FT-SST-061", "Inspección de Área: Laboratorio", "INSPECCION-LABORATORIO", "01", "02/02/2026"),
  INSPECCION_AREA_BODEGA: ft("FT-SST-062", "Inspección de Área: Bodega", "INSPECCION-BODEGA", "01", "02/02/2026"),
  INSPECCION_AREA_ADMINISTRATIVA: ft("FT-SST-063", "Inspección de Área: Administrativa", "INSPECCION-ADMINISTRATIVA", "01", "02/02/2026"),

  // ── Equipos de emergencia ──────────────────────────────
  INSPECCION_EQUIPOS_EMERGENCIA: ft("FT-SST-065", "Inspección de Equipos de Emergencia", "INSPECCION-EQUIPOS", "01", "02/02/2026"),
  INSPECCION_EXTINTOR: ft("FT-SST-066", "Inspección de Extintores", "INSPECCION-EXTINTORES", "01", "02/02/2026"),
  INSPECCION_BOTIQUIN: ft("FT-SST-067", "Inspección de Botiquines", "INSPECCION-BOTIQUINES", "01", "02/02/2026"),
  INSPECCION_CAMILLA: ft("FT-SST-068", "Inspección de Camillas", "INSPECCION-CAMILLAS", "01", "02/02/2026"),
  INSPECCION_KIT_DERRAMES: ft("FT-SST-069", "Inspección de Kits de Derrames", "INSPECCION-KIT-DERRAMES", "01", "02/02/2026"),
  // Códigos que el formato general (FT-SST-065) usa cuando se exporta una
  // sola categoría. Chocan con FT-SST-066…069 para el mismo equipo: el
  // custodio debe decidir cuál queda en el Listado Maestro.
  INSPECCION_EXTINTOR_GENERAL: ft("FT-SST-033", "Inspección de Extintor", "INSPECCION-EXTINTOR", "01", "02/02/2026"),
  INSPECCION_BOTIQUIN_GENERAL: ft("FT-SST-032", "Inspección de Botiquín", "INSPECCION-BOTIQUIN", "01", "02/02/2026"),
  INSPECCION_CAMILLA_GENERAL: ft("FT-SST-037", "Inspección de Camilla", "INSPECCION-CAMILLA", "01", "02/02/2026"),
  INSPECCION_KIT_DERRAMES_GENERAL: ft("FT-SST-050", "Inspección de Kit de Derrames", "INSPECCION-KIT", "01", "02/02/2026"),

  // ── Comités ────────────────────────────────────────────
  ACTA_COPASST: ft("FT-SST-008", "Acta de Reunión del Comité Paritario de Seguridad y Salud en el Trabajo", "ACTA-COPASST", "02", "01/04/2026"),
  ACTA_COCOLAB: ft("FT-SST-017", "Acta de Reunión del Comité de Convivencia Laboral", "ACTA-COCOLAB", "02", "01/04/2026"),

  // ── Gestión ────────────────────────────────────────────
  // FT-SST-060 también es la inspección de Planta de Pirólisis: código
  // duplicado que el custodio debe resolver en el Listado Maestro.
  PERFIL_SOCIODEMOGRAFICO: ft("FT-SST-060", "Perfil Sociodemográfico", "PERFIL-SOCIODEMOGRAFICO", "01", "08/06/2024"),
  INFORME_MENSUAL: ft("FT-SST-070", "Informe Mensual de Gestión SST", "INFORME-MENSUAL", "01", "25/08/2026"),
} as const satisfies Record<string, FormatoControlado>;

export type ClaveFormato = keyof typeof FORMATOS;

/**
 * PRC-SST-001 §7.5 — «CÓDIGO_NOMBRE-CORTO_Vxx». Para un registro diligenciado
 * se agrega lo que lo identifica (consecutivo, periodo…):
 * `FT-SST-021_ASISTENCIA_V01_EVT-2026-014.xlsx`.
 */
export function nombreArchivo(
  formato: FormatoControlado,
  extension: "pdf" | "xlsx",
  detalle?: string | null
): string {
  const base = `${formato.codigo}_${formato.nombreCorto}_V${formato.version}`;
  const sufijo = detalle ? `_${limpiarParaArchivo(detalle)}` : "";
  return `${base}${sufijo}.${extension}`;
}

/** Sin tildes, espacios ni caracteres que rompan `Content-Disposition`. */
function limpiarParaArchivo(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}
