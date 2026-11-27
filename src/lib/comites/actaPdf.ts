// ══════════════════════════════════════════════════════════
// Generador PDF — Actas COPASST (FT-SST-008) y COCOLAB (FT-SST-017)
//
// Presentación según PRC-SST-001 v02: membrete y pie de la plantilla V02,
// panel de datos, secciones numeradas con título negro en negrita, tablas con
// encabezado Azul Sirius y las firmas de quórum, presidente y secretario(a),
// que el acta conserva por su naturaleza jurídica (§9, nota de formatos FT).
// ══════════════════════════════════════════════════════════
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { decryptFirmaActa } from "@/lib/firmaCrypto";
import {
  RGB,
  formatearFecha,
  formatearHora,
} from "@/lib/documentos/estandar";
import {
  MARGEN_X,
  Y_CONTENIDO,
  anchoContenido,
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
import {
  FORMATO_COMITE,
  type ActaCocolab,
  type ActaCompleta,
  type ActaCopasst,
  type ComiteTipo,
} from "./types";

// ── Nombre de la organización (PRC-SST-001 §7.5) ─────────
// Primera mención con la razón social completa; las siguientes, «Sirius».
const RAZON_SOCIAL = "Sirius Regenerative Solutions S.A.S. ZOMAC";
const EMPRESA = "Sirius";

// ── Diccionarios de etiquetas ────────────────────────────
const ROL_LABEL: Record<string, string> = {
  presidente:            "Presidente(a)",
  secretaria:            "Secretario(a)",
  secretario:            "Secretario(a)",
  suplente_empleador:    "Suplente Empleador",
  suplente_empresa:      "Suplente Empresa",
  suplente_trabajadores: "Suplente Trabajadores",
  invitado:              "Invitado(a)",
};

const RESULTADO_LABEL: Record<string, string> = {
  ok:                 "Conforme",
  oportunidad_mejora: "Oportunidad de mejora",
  critico:            "Crítico",
};

const CATEGORIA_LABEL: Record<string, string> = {
  riesgo_psicosocial:  "Riesgo Psicosocial",
  convivencia_laboral: "Convivencia Laboral",
  articulacion_sgsst:  "Articulación con SG-SST",
  cultura_preventiva:  "Cultura Preventiva",
  otro:                "Otro",
};

const NOMBRE_LARGO: Record<ComiteTipo, string> = {
  COPASST: "Comité Paritario de Seguridad y Salud en el Trabajo (COPASST)",
  COCOLAB: "Comité de Convivencia Laboral (COCOLAB)",
};

interface BuildPdfOptions {
  acta: ActaCompleta;
  /** Se conserva por compatibilidad; el logo sale de la plantilla V02. */
  logoBase64?: string | null;
}

export async function generarPdfActaComite(
  options: BuildPdfOptions
): Promise<Buffer> {
  const { acta } = options;
  const comite: ComiteTipo = acta.comite;

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter", compress: true });

  let y = Y_CONTENIDO;
  y = renderPanelDatos(doc, y, acta, comite);

  if (comite === "COPASST") {
    renderSeccionesCopasst(doc, acta as ActaCopasst, y);
  } else {
    renderSeccionesCocolab(doc, acta as ActaCocolab, y);
  }

  aplicarMembreteYPie(doc, FORMATO_COMITE[comite]);
  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// LAYOUT HELPERS
// ══════════════════════════════════════════════════════════

/** Alto de línea en mm para un cuerpo en puntos. */
function lh(fontSize: number): number {
  return (fontSize / 72) * 25.4 * 1.3;
}

/** Fecha de celda: ISO → DD/MM/AAAA; texto ya formateado se respeta. */
function fechaCelda(valor: string | null | undefined): string {
  if (!valor) return "-";
  return /^\d{4}-\d{2}-\d{2}/.test(valor) ? formatearFecha(valor, "-") : celdaPdf(valor);
}

/**
 * Lista con viñetas o numerada. La viñeta y el número van en Azul Sirius
 * (PRC-SST-001 §7.1: «numeración de ítems… viñetas de acento»).
 */
function listaItems(
  doc: jsPDF,
  items: string[],
  y: number,
  opts: { numbered?: boolean; fs?: number } = {}
): number {
  const { numbered = false, fs: fontSize = 9 } = opts;
  const x = MARGEN_X + 5;
  const ancho = anchoContenido(doc) - 13;
  const l = lh(fontSize);
  for (let i = 0; i < items.length; i++) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(fontSize);
    const lines = doc.splitTextToSize(textoPdf(items[i]), ancho) as string[];
    y = asegurarEspacio(doc, y, lines.length * l + 1);
    const base = y + l * 0.8;
    if (numbered) {
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...RGB.AZUL_SIRIUS);
      doc.text(`${i + 1}.`, x, base);
    } else {
      doc.setFillColor(...RGB.AZUL_SIRIUS);
      doc.circle(x + 1, base - 1.1, 0.8, "F");
    }
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...RGB.NAVY);
    doc.text(lines, x + 6, base);
    y += lines.length * l + 0.8;
  }
  return y + 1.5;
}

/**
 * Constancia con marca: visto en Verde Sirius (sin novedad) o equis en negrita
 * Navy (con novedad). Se dibujan con líneas: ✓ y ✗ no existen en las fuentes
 * estándar de PDF.
 */
function checkItem(doc: jsPDF, texto: string, ok: boolean, y: number): number {
  const x = MARGEN_X + 3;
  const ancho = anchoContenido(doc) - 13;
  doc.setFontSize(9);
  doc.setFont("helvetica", ok ? "normal" : "bold");
  const lines = doc.splitTextToSize(textoPdf(texto), ancho) as string[];
  const l = lh(9);
  y = asegurarEspacio(doc, y, lines.length * l + 1);
  const base = y + l * 0.8;

  doc.setLineWidth(0.5);
  if (ok) {
    doc.setDrawColor(...RGB.VERDE_SIRIUS);
    doc.line(x, base - 1.4, x + 1.1, base - 0.2);
    doc.line(x + 1.1, base - 0.2, x + 3, base - 2.9);
  } else {
    doc.setDrawColor(...RGB.NAVY);
    doc.line(x, base - 2.8, x + 2.6, base - 0.2);
    doc.line(x, base - 0.2, x + 2.6, base - 2.8);
  }
  doc.setTextColor(...RGB.NAVY);
  doc.text(lines, x + 7, base);
  return y + lines.length * l + 0.8;
}

/** Nota en cursiva gris auxiliar. */
function nota(doc: jsPDF, texto: string, y: number): number {
  return parrafo(doc, texto, y, { estilo: "italic", color: RGB.GRIS_AUXILIAR });
}

// ══════════════════════════════════════════════════════════
// SECCIONES ESTRUCTURALES
// ══════════════════════════════════════════════════════════

function renderPanelDatos(
  doc: jsPDF, y: number, acta: ActaCompleta, comite: ComiteTipo
): number {
  y = tablaDatos(
    doc,
    [
      ["Empresa", RAZON_SOCIAL],
      ["Fecha de reunión", formatearFecha(acta.fechaReunion, "-")],
      ["Comité", NOMBRE_LARGO[comite]],
      ["Hora de inicio", formatearHora(acta.horaInicio, "-")],
      ["Acta N.º", acta.numeroActa],
      ["Hora de cierre", formatearHora(acta.horaCierre, "-")],
      ["Mes evaluado", acta.mesEvaluado],
      ["Lugar", acta.lugar],
    ],
    y,
    { tamano: 8.5 }
  );
  return y + 3;
}

// ── Tabla de quórum ──────────────────────────────────────
function renderTablaQuorum(
  doc: jsPDF, acta: ActaCompleta, comite: ComiteTipo, y: number
): number {
  const CW = anchoContenido(doc);
  const asistentes = acta.asistentes.filter((a) => a.asistio !== false);
  const hasFirmas  = asistentes.some((a) => a.firma && a.firma.length > 0);
  const rowH       = hasFirmas ? 24 : 8;

  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 8.5 }),
    startY: y,
    bodyStyles: { minCellHeight: rowH },
    columnStyles: {
      0: { cellWidth: 44 },
      1: { cellWidth: 26, halign: "center" },
      2: { cellWidth: 40 },
      3: { cellWidth: 30 },
      4: { cellWidth: CW - 44 - 26 - 40 - 30, halign: "center" },
    },
    head: [["Nombre completo", "N.º identificación", "Cargo en la empresa", `Rol en el ${comite}`, "Firma"]],
    body: asistentes.map((a) => [
      celdaPdf(a.nombre),
      celdaPdf(a.cedula),
      celdaPdf(a.cargo),
      celdaPdf(a.rol ? (ROL_LABEL[a.rol.toLowerCase()] || a.rol) : ""),
      "",
    ]),
    didDrawCell: (data) => {
      if (data.section === "body" && data.column.index === 4 && hasFirmas) {
        const firma = asistentes[data.row.index]?.firma;
        if (firma && firma.startsWith("data:")) {
          try {
            const { x, y: cy, width, height } = data.cell;
            doc.addImage(firma, "PNG", x + 2, cy + 1, width - 4, height - 2);
          } catch { /* ignorar */ }
        }
      }
    },
  });
  return finTabla(doc) + 5;
}

// ── Tabla de compromisos ─────────────────────────────────
function renderTablaCompromisos(doc: jsPDF, acta: ActaCompleta, y: number): number {
  if (acta.compromisos.length === 0) {
    return nota(doc, "Sin compromisos registrados para este período.", y);
  }
  const CW = anchoContenido(doc);
  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 8.5 }),
    startY: y,
    columnStyles: {
      0: { cellWidth: CW * 0.55 },
      1: { cellWidth: CW * 0.25 },
      2: { cellWidth: CW * 0.20, halign: "center" },
    },
    head: [["Compromiso", "Responsable", "Fecha límite"]],
    body: acta.compromisos.map((c) => [
      celdaPdf(c.compromiso),
      celdaPdf(c.responsable),
      fechaCelda(c.fechaLimite),
    ]),
  });
  return finTabla(doc) + 5;
}

// ── Firmas ────────────────────────────────────────────────
function renderFirmasSection(doc: jsPDF, acta: ActaCompleta, y: number): number {
  type FR = { nombre: string; cedula: string; cargo: string; img: string | null };

  // Resuelve a partir del campo encriptado del cabecera (FirmaModal)
  const resolverEnc = (enc: string | null | undefined): FR => {
    if (enc) {
      try {
        const d = decryptFirmaActa(enc);
        return { nombre: d.nombre, cedula: d.cedula, cargo: d.cargo, img: d.signature };
      } catch { /* ignorar */ }
    }
    return { nombre: "", cedula: "", cargo: "", img: null };
  };

  // Resuelve a partir del asistente que firmó directamente (AsistenteFirmaModal)
  const resolverAsistente = (roles: string[]): FR => {
    const found = acta.asistentes.find((a) => {
      if (!a.firma) return false;
      const r = a.rol?.toLowerCase().trim() ?? "";
      return roles.some((role) => r === role || r.startsWith(role));
    });
    if (found) {
      return {
        nombre: found.nombre || "",
        cedula: found.cedula || "",
        cargo: found.cargo || "",
        img: found.firma && found.firma.startsWith("data:") ? found.firma : null,
      };
    }
    return { nombre: "", cedula: "", cargo: "", img: null };
  };

  // Prioridad: firma del cabecera (proceso formal) → firma del asistente (firma directa)
  const resPres = resolverEnc(acta.firmaPresidente);
  const presData: FR = resPres.nombre ? resPres : resolverAsistente(["presidente"]);
  const resSec  = resolverEnc(acta.firmaSecretario);
  const secData: FR = resSec.nombre ? resSec : resolverAsistente(["secretaria", "secretario"]);

  const secLabel = acta.comite === "COCOLAB" ? "Secretaria" : "Secretario(a)";
  const firmas = [
    { rol: `Presidente ${acta.comite}`, ...presData },
    { rol: `${secLabel} ${acta.comite}`, ...secData },
  ];

  return bloqueFirmas(
    doc,
    firmas.map((f) => ({
      rol: f.rol,
      nombre: f.nombre || null,
      // La cédula identifica a quien firma: va junto al cargo.
      cargo: [f.cedula ? `C.C. ${f.cedula}` : "", f.cargo].filter(Boolean).join(" · ") || null,
      imagen: f.img && f.img.startsWith("data:") ? f.img : null,
    })),
    y,
    { porFila: 2, altoFirma: 30 }
  );
}

// ══════════════════════════════════════════════════════════
// SECCIONES COPASST
// ══════════════════════════════════════════════════════════
function renderSeccionesCopasst(doc: jsPDF, acta: ActaCopasst, y: number): number {
  const mes = acta.mesEvaluado;
  const CW = anchoContenido(doc);

  // 1. Apertura con propósito
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "1. Apertura con propósito", y);
  y = parrafo(doc,
    `Se inicia la sesión mensual del COPASST correspondiente al mes de ${mes}, reiterando el ` +
    `compromiso institucional de ${EMPRESA} con la prevención de riesgos laborales, la promoción ` +
    `del autocuidado y el fortalecimiento de la cultura de seguridad en la planta de pirolisis, ` +
    `laboratorio y áreas administrativas, en cumplimiento del Decreto 1072 de 2015 y la Resolución ` +
    `0312 de 2019. Se resalta la importancia de mantener la mejora continua en los procesos de ` +
    `identificación de peligros, evaluación y control de riesgos, promoviendo la participación de ` +
    `todos los colaboradores.`,
    y);

  // 2. Verificación de quórum
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "2. Verificación de quórum", y);
  y = parrafo(doc,
    "Verificada la asistencia de los integrantes del comité, se constata la existencia de quórum " +
    "deliberativo y decisorio, dando validez al desarrollo de la reunión.",
    y);
  y += 1;
  y = renderTablaQuorum(doc, acta, "COPASST", y);

  // 3. Orden del día
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "3. Orden del día", y);
  y = listaItems(doc, [
    "Apertura con enfoque preventivo y cultura de autocuidado.",
    "Verificación del quórum.",
    "Análisis de accidentes e incidentes de trabajo.",
    "Revisión de actos y condiciones inseguras.",
    "Capacitación e inspecciones de seguridad.",
    "Novedades administrativas del COPASST.",
    "Compromisos y cierre.",
  ], y, { numbered: true });
  y = parrafo(doc, "El orden del día es aprobado por unanimidad.", y, { estilo: "italic" });

  // 4. Análisis de accidentes e incidentes
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "4. Análisis de accidentes e incidentes de trabajo", y);
  y = parrafo(doc, `Durante el mes de ${mes}, se da constancia de que:`, y);
  y = checkItem(doc,
    acta.accidentesPresentados
      ? `Se presentaron accidentes de trabajo.${acta.accidentesDetalle ? " " + acta.accidentesDetalle : ""}`
      : "No se presentaron accidentes de trabajo.",
    !acta.accidentesPresentados, y);
  y = checkItem(doc,
    acta.incidentesPresentados
      ? `Se presentaron incidentes laborales.${acta.incidentesDetalle ? " " + acta.incidentesDetalle : ""}`
      : "No se presentaron incidentes laborales.",
    !acta.incidentesPresentados, y);
  if (!acta.accidentesPresentados && !acta.incidentesPresentados) {
    y += 1;
    y = nota(doc,
      "Este resultado refleja un entorno laboral responsable que promueve el reporte de " +
      "condiciones subastándar como herramienta preventiva y no correctiva.",
      y);
  }

  // 5. Condiciones inseguras
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "5. Revisión de actos y condiciones inseguras", y);
  y = parrafo(doc,
    "Se realizó evaluación de condiciones a los colaboradores, promoviendo el reporte de " +
    "condiciones subastándar como herramienta preventiva y no correctiva.",
    y);
  y += 1;
  if (acta.condicionesInseguras.length === 0) {
    y = nota(doc, "No se identificaron condiciones inseguras en el período.", y);
  } else {
    const hasCritico = acta.condicionesInseguras.some((c) => c.resultado === "critico");
    autoTable(doc, {
      ...opcionesTabla(doc, { tamano: 8.5 }),
      startY: y,
      columnStyles: {
        0: { cellWidth: CW * 0.50 },
        1: { cellWidth: CW * 0.22, halign: "center" },
        2: { cellWidth: CW * 0.28 },
      },
      head: [["Descripción de la condición", "Resultado", "Observación"]],
      body: acta.condicionesInseguras.map((c) => [
        celdaPdf(c.descripcion),
        {
          content: celdaPdf(RESULTADO_LABEL[c.resultado] || c.resultado),
          // Paleta §7.1: lo desfavorable en negrita, sin rojos ni naranjas.
          styles: estiloResultado(c.resultado !== "ok"),
        },
        celdaPdf(c.observacion),
      ]),
    });
    y = finTabla(doc) + 3;
    y = parrafo(doc,
      hasCritico
        ? "Resultado: Se identificaron condiciones críticas que requieren atención inmediata."
        : "Resultado: No se identificaron condiciones críticas. Las oportunidades de mejora detectadas fueron gestionadas de manera preventiva.",
      y, { estilo: hasCritico ? "bold" : "italic", color: hasCritico ? RGB.NAVY : RGB.GRIS_AUXILIAR });
  }

  // 6. Capacitaciones
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "6. Capacitación e inspecciones de seguridad", y);

  const totalCapacitaciones = acta.capacitaciones.length + (acta.capacitacionesManuales?.length || 0);

  if (totalCapacitaciones === 0) {
    y = parrafo(doc,
      `Se realizó evaluación de conocimientos a los colaboradores, evidenciando apropiación ` +
      `general de los conceptos. Sin capacitaciones formales registradas en el período de ${mes}.`,
      y);
  } else {
    y = parrafo(doc,
      `Se realizó capacitación al equipo de COPASST: Rol estratégico del COPASST en la ` +
      `prevención de accidentes y enfermedades laborales, durante el mes de ${mes}.`,
      y);
    y += 1;

    // Combinar capacitaciones vinculadas y manuales
    const todasLasCapacitaciones = [
      ...acta.capacitaciones.map((c) => [celdaPdf(c.tema), fechaCelda(c.fechaEjecucion)]),
      ...(acta.capacitacionesManuales || []).map((c) => [
        celdaPdf(c.tema),
        fechaCelda(c.fechaEjecucion),
      ]),
    ];

    autoTable(doc, {
      ...opcionesTabla(doc, { tamano: 8.5 }),
      startY: y,
      columnStyles: { 0: { cellWidth: CW * 0.72 }, 1: { cellWidth: CW * 0.28, halign: "center" } },
      head: [["Tema de capacitación", "Fecha de ejecución"]],
      body: todasLasCapacitaciones,
    });
    y = finTabla(doc) + 3;
    y = nota(doc,
      "La actualización se realiza conforme a la normativa vigente y queda aprobada por el comité.",
      y);
  }

  // 7. Novedades administrativas
  y = asegurarEspacio(doc, y, 25);
  y = tituloSeccion(doc, "7. Novedades administrativas del COPASST", y);
  const novedades = acta.novedadesAdministrativas?.trim();
  y = novedades
    ? parrafo(doc, novedades, y)
    : nota(doc, "Sin novedades administrativas para el presente período.", y);

  // 8. Compromisos
  y = asegurarEspacio(doc, y, 35);
  y = tituloSeccion(doc, "8. Compromisos", y);
  y = renderTablaCompromisos(doc, acta, y);

  // 9. Cierre
  y = asegurarEspacio(doc, y, 30);
  y = tituloSeccion(doc, "9. Cierre", y);
  y = parrafo(doc,
    `No siendo otro el objeto de la reunión, se da por finalizada la sesión del COPASST ` +
    `correspondiente a ${mes}, dejando constancia de que este comité continúa siendo un espacio ` +
    `estratégico para proteger la vida, fortalecer la operación segura y consolidar la cultura ` +
    `preventiva en ${EMPRESA}.`,
    y);

  // Firmas: título y firmas en la misma hoja.
  y = asegurarEspacio(doc, y, 75);
  y = tituloSeccion(doc, "Firmas", y);
  return renderFirmasSection(doc, acta, y + 2);
}

// ══════════════════════════════════════════════════════════
// SECCIONES COCOLAB
// ══════════════════════════════════════════════════════════
function renderSeccionesCocolab(doc: jsPDF, acta: ActaCocolab, y: number): number {
  const mes = acta.mesEvaluado;

  // 1. Apertura con sentido
  y = asegurarEspacio(doc, y, 50);
  y = tituloSeccion(doc, "1. Apertura con sentido", y);
  y = parrafo(doc,
    `Se inicia la sesión ordinaria del Comité de Convivencia Laboral correspondiente al mes de ` +
    `${mes}, reiterando el compromiso institucional de ${EMPRESA} con la promoción de relaciones ` +
    `laborales basadas en el respeto, la comunicación asertiva y la prevención temprana de ` +
    `situaciones que puedan afectar la dignidad humana, en cumplimiento de la normativa vigente. ` +
    `Durante este período, se resalta el fortalecimiento de la convivencia laboral a través de ` +
    `estrategias integrales que articulan el bienestar emocional, la gestión del riesgo psicosocial ` +
    `y la construcción de entornos laborales saludables y sostenibles, en cumplimiento de la ` +
    `Resolución 652 de 2012, Resolución 1356 de 2012 y Resolución 446 de 2020. Se recuerda que el ` +
    `COCOLAB es un espacio preventivo, confidencial y conciliador, orientado al fortalecimiento del ` +
    `clima organizacional.`,
    y);

  // 2. Verificación de quórum
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "2. Verificación de quórum", y);
  y = parrafo(doc,
    "Verificada la asistencia de los integrantes del comité, se constata la existencia de quórum " +
    "deliberativo y decisorio, permitiendo el desarrollo formal de la reunión.",
    y);
  y += 1;
  y = renderTablaQuorum(doc, acta, "COCOLAB", y);

  // 3. Orden del día
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "3. Orden del día", y);
  y = listaItems(doc, [
    "Apertura y encuadre del espacio COCOLAB.",
    "Verificación del quórum.",
    "Revisión de situaciones de convivencia laboral del mes.",
    "Acciones de prevención y fortalecimiento del clima laboral.",
    "Compromisos.",
    "Cierre reflexivo.",
  ], y);
  y = parrafo(doc, "El orden del día es aprobado por unanimidad.", y, { estilo: "italic" });

  // 4. Revisión situaciones de convivencia laboral
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "4. Revisión de situaciones de convivencia laboral", y);
  y = parrafo(doc, `Durante el mes de ${mes}, el comité deja constancia de que:`, y);
  y = checkItem(doc,
    acta.quejasAcoso
      ? `Se recibieron quejas formales por presunto acoso laboral.${acta.quejasAcosoDetalle ? " " + acta.quejasAcosoDetalle : ""}`
      : "No se recibieron quejas formales por presunto acoso laboral.",
    !acta.quejasAcoso, y);
  y = checkItem(doc,
    acta.conflictosLaborales
      ? `Se reportaron conflictos laborales que requirieron intervención del COCOLAB.${acta.conflictosLaboralesDetalle ? " " + acta.conflictosLaboralesDetalle : ""}`
      : "No se reportaron conflictos laborales que requirieran intervención del COCOLAB.",
    !acta.conflictosLaborales, y);
  y += 1;
  y = nota(doc,
    "Este resultado refleja un ambiente laboral basado en el respeto, la comunicación asertiva " +
    "y la corresponsabilidad en las interacciones.",
    y);

  // 5. Acciones preventivas
  y = asegurarEspacio(doc, y, 35);
  y = tituloSeccion(doc, "5. Acciones de prevención y fortalecimiento del clima laboral", y);
  y = parrafo(doc, "El comité destaca como acciones preventivas:", y);
  if (acta.accionesPreventivas.length === 0) {
    y = nota(doc, "Sin acciones preventivas registradas para este período.", y);
  } else {
    y = listaItems(
      doc,
      acta.accionesPreventivas.map(
        (accion) => `${CATEGORIA_LABEL[accion.categoria] || accion.categoria}: ${accion.descripcion}`
      ),
      y
    );
  }

  // 6. Compromisos
  y = asegurarEspacio(doc, y, 35);
  y = tituloSeccion(doc, "6. Compromisos", y);
  y = renderTablaCompromisos(doc, acta, y);

  // 7. Cierre consciente
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "7. Cierre consciente", y);
  y = parrafo(doc,
    `No siendo otro el objeto de la reunión, se da por finalizada la sesión del COCOLAB ` +
    `correspondiente al mes de ${mes}, reiterando el compromiso al equipo de COCOLAB: que la ` +
    `convivencia laboral es una responsabilidad compartida y un pilar fundamental para la ` +
    `sostenibilidad organizacional.`,
    y);
  y += 1;
  y = parrafo(doc,
    `El comité reafirma su disposición como espacio seguro, imparcial y preventivo al servicio ` +
    `de todos los colaboradores de ${EMPRESA}.`,
    y, { estilo: "italic" });

  // Firmas: título y firmas en la misma hoja.
  y = asegurarEspacio(doc, y, 75);
  y = tituloSeccion(doc, "Firmas", y);
  return renderFirmasSection(doc, acta, y + 2);
}
