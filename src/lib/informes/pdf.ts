// ══════════════════════════════════════════════════════════
// Generador PDF — Informe mensual de gestión SST (FT-SST-070)
//
// Presentación según PRC-SST-001 v02: membrete y pie de la plantilla V02,
// títulos de sección en negro, tablas con encabezado Azul Sirius y filas
// alternas, cifras con coma decimal y fechas DD/MM/AAAA.
//
// Siete secciones, en el orden del formato impreso:
//   1. Estadísticas legales (los 18 indicadores)
//   2. Gestión de accidentes de trabajo con lesión
//   3. Gestión de investigación de accidentes
//   4. Gestión de medicina laboral
//   5. Consolidado de inspecciones
//   6. Actividades de promoción y prevención
//   7. Inducción y reinducción (tablas separadas, como exige el formato)
// ══════════════════════════════════════════════════════════
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  RGB,
  formatearFecha,
  formatearFechaHora,
  formatearNumero,
} from "@/lib/documentos/estandar";
import { FORMATOS } from "@/lib/documentos/listadoMaestro";
import {
  MARGEN_X,
  Y_CONTENIDO,
  anchoContenido,
  aplicarMembreteYPie,
  asegurarEspacio,
  celdaPdf,
  finTabla,
  opcionesTabla,
  parrafo,
  tablaDatos,
  textoPdf,
  tituloSeccion,
} from "@/lib/documentos/pdf";
import type { InformeMensual } from "./types";

const FORMATO = FORMATOS.INFORME_MENSUAL;

/**
 * PRC-SST-001 §7.5: primera mención con la razón social completa. Se usa si
 * el entorno no define SST_RAZON_SOCIAL ni EMPRESA_RAZON_SOCIAL; el membrete
 * de la plantilla V02 ya no lleva datos de la empresa, así que el PDF no exige
 * las variables EMPRESA_* para generarse.
 */
const RAZON_SOCIAL_POR_DEFECTO = "Sirius Regenerative Solutions S.A.S. ZOMAC";

/** Fecha para celdas de PDF: «-» cuando falta (el guion largo no se dibuja). */
const fecha = (iso: string | null | undefined) => formatearFecha(iso, "-");

/** Cifra con coma decimal; los conteos van sin decimales. */
const cifra = (n: number) => formatearNumero(n, Number.isInteger(n) ? 0 : 2, "-");

/** Mensaje uniforme para una sección sin registros en el periodo. */
function sinRegistros(doc: jsPDF, y: number, texto: string): number {
  return parrafo(doc, texto, y, {
    tamano: 8.5,
    estilo: "italic",
    color: RGB.GRIS_AUXILIAR,
  });
}

/**
 * Recuadro de aviso dentro de la paleta institucional (§7.1 no admite rojos):
 * borde Azul Sirius, fondo azul claro y el título en negrita.
 */
function recuadroAviso(doc: jsPDF, y: number, titulo: string, lineas: string[]): number {
  const M = MARGEN_X;
  const CW = anchoContenido(doc);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  // Una línea larga se parte: el alto se calcula con las líneas ya partidas.
  const partidas = lineas.flatMap(
    (linea) => doc.splitTextToSize(textoPdf(linea), CW - 10) as string[]
  );
  const alto = 7 + partidas.length * 4;
  y = asegurarEspacio(doc, y, alto);

  doc.setFillColor(...RGB.AZUL_FILA_PAR);
  doc.setDrawColor(...RGB.AZUL_SIRIUS);
  doc.setLineWidth(0.4);
  doc.rect(M, y, CW, alto, "FD");

  doc.setTextColor(...RGB.NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.text(textoPdf(titulo), M + 3, y + 4.8);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  partidas.forEach((linea, i) => {
    doc.text(linea, M + 5, y + 9 + i * 4);
  });

  return y + alto + 4;
}

export function generarPdfInformeMensual(informe: InformeMensual): Buffer {
  // `compress` importa: sin él, jsPDF guarda el logo PNG descomprimido.
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "letter",
    compress: true,
  });

  let y = Y_CONTENIDO;
  y = renderPanelDatos(doc, y, informe);
  y = renderAvisoOrganizacion(doc, y, informe);
  y = renderAvisoIncompleto(doc, y, informe);
  y = renderEstadisticasLegales(doc, y, informe);
  y = renderAccidentes(doc, y, informe);
  y = renderInvestigaciones(doc, y, informe);
  y = renderMedicinaLaboral(doc, y, informe);
  y = renderInspecciones(doc, y, informe);
  y = renderActividades(doc, y, informe);
  renderInduccionesReinducciones(doc, y, informe);

  // El periodo va en el título del membrete: queda a la vista en cada hoja.
  aplicarMembreteYPie(doc, FORMATO, {
    titulo: `${FORMATO.titulo} · ${informe.periodo.etiqueta}`,
  });

  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// Secciones
// ══════════════════════════════════════════════════════════

function renderPanelDatos(doc: jsPDF, y: number, informe: InformeMensual): number {
  const org = informe.organizacion;
  y = tablaDatos(
    doc,
    [
      ["Empresa", org.razonSocial || RAZON_SOCIAL_POR_DEFECTO],
      ["Periodo", informe.periodo.etiqueta],
      ["Responsable", org.responsableNombre],
      ["Desde", fecha(informe.periodo.desde)],
      ["Cargo", org.responsableCargo],
      ["Hasta", fecha(informe.periodo.hasta)],
      ["Licencia SST", `No. ${org.licenciaSST}`],
      ["Generado", formatearFechaHora(informe.generadoEn, "-")],
    ],
    y
  );
  return y + 5;
}

/**
 * Avisa cuando el encabezado salió con datos de reserva.
 *
 * El responsable y la licencia son datos que la ARL verifica. Si el entorno no
 * los define, el documento igual se genera —para no bloquear el trabajo— pero
 * debe decir en su cara que hay que revisarlos.
 */
function renderAvisoOrganizacion(doc: jsPDF, y: number, informe: InformeMensual): number {
  if (!informe.organizacion.usandoValoresPorDefecto) return y;
  const campos = informe.organizacion.camposPorDefecto.join(", ");
  return recuadroAviso(doc, y, "Verificar el encabezado antes de firmar", [
    `Se usaron valores de reserva para: ${campos}.`,
  ]);
}

/**
 * Avisa en el propio documento si alguna consulta falló.
 *
 * Un mes sin actividad y un mes con la consulta rota producen las mismas
 * tablas vacías; quien firma el informe necesita poder distinguirlos.
 */
function renderAvisoIncompleto(doc: jsPDF, y: number, informe: InformeMensual): number {
  if (informe.seccionesIncompletas.length === 0) return y;
  return recuadroAviso(
    doc,
    y,
    "Informe incompleto: las siguientes consultas no se pudieron leer",
    informe.seccionesIncompletas.map((fallo) => `· ${fallo}`)
  );
}

function renderEstadisticasLegales(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "1. ESTADÍSTICAS LEGALES", y);

  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Indicador", "Valor", "Fuente"]],
    columnStyles: {
      0: { cellWidth: CW * 0.62 },
      1: { cellWidth: CW * 0.13, halign: "center", fontStyle: "bold" },
      2: { cellWidth: CW * 0.25, fontSize: 7.5, textColor: RGB.GRIS_AUXILIAR },
    },
    body: informe.estadisticasLegales.map((f) => [
      celdaPdf(f.indicador),
      cifra(f.valor),
      celdaPdf(f.origen),
    ]),
  });

  return finTabla(doc) + 5;
}

function renderAccidentes(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "2. GESTIÓN DE ACCIDENTES DE TRABAJO CON LESIÓN", y);

  const filas = informe.accidentes.filasAccidentes;
  if (filas.length === 0) {
    return sinRegistros(doc, y, "No se registraron accidentes de trabajo con lesión en el periodo.");
  }

  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Trabajador", "Fecha", "Tipo de lesión", "Causa principal", "Días inc.", "Grave"]],
    columnStyles: {
      0: { cellWidth: CW * 0.22 },
      1: { cellWidth: CW * 0.12, halign: "center" },
      2: { cellWidth: CW * 0.2 },
      3: { cellWidth: CW * 0.29 },
      4: { cellWidth: CW * 0.09, halign: "center" },
      5: { cellWidth: CW * 0.08, halign: "center" },
    },
    body: filas.map((f) => [
      celdaPdf(f.nombreTrabajador),
      fecha(f.fechaEvento),
      celdaPdf(f.tipoLesion),
      celdaPdf(f.causaPrincipal),
      cifra(f.diasIncapacidad),
      f.accidenteGrave ? "Sí" : "No",
    ]),
  });

  return finTabla(doc) + 5;
}

function renderInvestigaciones(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "3. GESTIÓN DE INVESTIGACIÓN DE ACCIDENTES", y);

  const filas = informe.accidentes.filasInvestigaciones;
  if (filas.length === 0) {
    return sinRegistros(doc, y, "No hubo investigaciones de accidentes en el periodo.");
  }

  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Trabajador", "Acción preventiva", "Acción correctiva", "Ejecución"]],
    columnStyles: {
      0: { cellWidth: CW * 0.22 },
      1: { cellWidth: CW * 0.3 },
      2: { cellWidth: CW * 0.3 },
      3: { cellWidth: CW * 0.18, halign: "center" },
    },
    body: filas.map((f) => [
      celdaPdf(f.nombreTrabajador),
      celdaPdf(f.accionPreventiva),
      celdaPdf(f.accionCorrectiva),
      fecha(f.fechaEjecucion),
    ]),
  });

  return finTabla(doc) + 5;
}

function renderMedicinaLaboral(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 45);
  y = tituloSeccion(doc, "4. GESTIÓN DE MEDICINA LABORAL", y);

  const filas = informe.medicinaLaboral.filasSeguimientos;
  if (filas.length === 0) {
    return sinRegistros(doc, y, "No se registraron seguimientos médicos en el periodo.");
  }

  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Trabajador", "Tipo de seguimiento", "Observaciones"]],
    columnStyles: {
      0: { cellWidth: CW * 0.25 },
      1: { cellWidth: CW * 0.25 },
      2: { cellWidth: CW * 0.5 },
    },
    body: filas.map((f) => [
      celdaPdf(f.nombreTrabajador),
      celdaPdf(f.tipoSeguimiento),
      celdaPdf(f.observaciones),
    ]),
  });

  return finTabla(doc) + 5;
}

function renderInspecciones(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "5. CONSOLIDADO DE INSPECCIONES", y);

  // Resumen por tipo: es lo que la ARL revisa primero.
  const filaTotal = informe.inspecciones.porTipo.length;
  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Tipo de inspección", "Realizadas"]],
    columnStyles: {
      0: { cellWidth: CW * 0.8 },
      1: { cellWidth: CW * 0.2, halign: "center", fontStyle: "bold" },
    },
    body: [
      ...informe.inspecciones.porTipo.map((t) => [celdaPdf(t.etiqueta), cifra(t.cantidad)]),
      ["TOTAL", cifra(informe.inspecciones.total)],
    ],
    didParseCell: (data) => {
      // Última fila = total.
      if (data.section === "body" && data.row.index === filaTotal) {
        data.cell.styles.fillColor = RGB.GRIS_CLARO;
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  y = finTabla(doc) + 5;

  if (informe.inspecciones.filas.length === 0) {
    return sinRegistros(doc, y, "No se realizaron inspecciones en el periodo.");
  }

  y = asegurarEspacio(doc, y, 40);
  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Consecutivo", "Fecha", "Tipo", "Área", "Inspector", "Estado"]],
    columnStyles: {
      // El consecutivo de áreas (INSPA-LAB-20261030-7J4D) no debe partirse.
      0: { cellWidth: CW * 0.25, fontSize: 7.5 },
      1: { cellWidth: CW * 0.11, halign: "center" },
      2: { cellWidth: CW * 0.19 },
      3: { cellWidth: CW * 0.13 },
      4: { cellWidth: CW * 0.19 },
      5: { cellWidth: CW * 0.13, halign: "center" },
    },
    body: informe.inspecciones.filas.map((f) => [
      celdaPdf(f.consecutivo),
      fecha(f.fecha),
      celdaPdf(f.tipoEtiqueta),
      celdaPdf(f.area),
      celdaPdf(f.inspector),
      celdaPdf(f.estado),
    ]),
  });

  return finTabla(doc) + 5;
}

function renderActividades(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 55);
  y = tituloSeccion(doc, "6. ACTIVIDADES DE PROMOCIÓN Y PREVENCIÓN", y);

  const a = informe.actividades;
  y = parrafo(
    doc,
    `En el periodo se ejecutaron ${cifra(a.total)} actividades de promoción y prevención: ` +
      `${cifra(a.capacitaciones)} capacitaciones (con ${cifra(a.totalParticipantes)} asistencias registradas), ` +
      `${cifra(a.inducciones)} inducciones, ${cifra(a.reinducciones)} reinducciones, ` +
      `${cifra(a.inspecciones)} inspecciones de seguridad ` +
      `y ${cifra(a.reunionesComite)} reuniones de comité.`,
    y,
    { tamano: 8.5 }
  );
  y += 1;

  if (a.filas.length === 0) {
    return sinRegistros(
      doc,
      y,
      "No se registraron actividades de promoción y prevención en el periodo."
    );
  }

  y = asegurarEspacio(doc, y, 40);
  autoTable(doc, {
    ...opcionesTabla(doc),
    startY: y,
    head: [["Fecha", "Origen", "Actividad", "Responsable / lugar", "Particip."]],
    columnStyles: {
      0: { cellWidth: CW * 0.11, halign: "center" },
      1: { cellWidth: CW * 0.14 },
      2: { cellWidth: CW * 0.4 },
      3: { cellWidth: CW * 0.25 },
      4: { cellWidth: CW * 0.1, halign: "center" },
    },
    body: a.filas.map((f) => [
      fecha(f.fecha),
      celdaPdf(f.origen),
      celdaPdf(f.descripcion),
      celdaPdf(f.responsable),
      f.participantes === null ? "-" : cifra(f.participantes),
    ]),
  });

  return finTabla(doc) + 5;
}

/**
 * Agrupa las filas de un origen por fecha, contando trabajadores.
 *
 * Cada registro de inducción es de un solo trabajador; el formato impreso pide
 * una fila por jornada con el total de asistentes.
 */
function agruparPorFecha(
  filas: InformeMensual["actividades"]["filas"],
  origen: string
): { fecha: string; responsable: string; trabajadores: number }[] {
  const porFecha = new Map<
    string,
    { responsables: Set<string>; trabajadores: number }
  >();

  for (const f of filas) {
    if (f.origen !== origen) continue;
    const actual = porFecha.get(f.fecha) ?? {
      responsables: new Set<string>(),
      trabajadores: 0,
    };
    actual.trabajadores += 1;
    if (f.responsable && f.responsable !== "—") {
      actual.responsables.add(f.responsable);
    }
    porFecha.set(f.fecha, actual);
  }

  return [...porFecha.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([fecha, v]) => ({
      fecha,
      responsable: v.responsables.size > 0 ? [...v.responsables].join(", ") : "—",
      trabajadores: v.trabajadores,
    }));
}

/**
 * Inducción y reinducción, cada una en su tabla.
 *
 * El formato impreso las exige separadas y la Resolución 0312/2019 las evalúa
 * bajo estándares distintos (1.2.2 y 2.8.1), aunque el sistema las guarde en
 * la misma tabla de Airtable.
 */
function renderInduccionesReinducciones(doc: jsPDF, y: number, informe: InformeMensual): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 50);
  y = tituloSeccion(doc, "7. INDUCCIÓN Y REINDUCCIÓN EN SST", y);

  const bloques: { titulo: string; origen: string }[] = [
    { titulo: "7.1 Inducción en SST ejecutada", origen: "Inducción" },
    { titulo: "7.2 Reinducción en SST ejecutada", origen: "Reinducción" },
  ];

  for (const bloque of bloques) {
    const jornadas = agruparPorFecha(informe.actividades.filas, bloque.origen);

    y = asegurarEspacio(doc, y, 30);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(...RGB.NEGRO);
    doc.text(textoPdf(bloque.titulo), MARGEN_X, y + 3);
    y += 5.5;

    if (jornadas.length === 0) {
      y = sinRegistros(
        doc,
        y,
        `No se registraron jornadas de ${bloque.origen.toLowerCase()} en el periodo.`
      );
      y += 2;
      continue;
    }

    autoTable(doc, {
      ...opcionesTabla(doc),
      startY: y,
      head: [["Fecha", "Responsable", "N.º de trabajadores"]],
      columnStyles: {
        0: { cellWidth: CW * 0.2, halign: "center" },
        1: { cellWidth: CW * 0.55 },
        2: { cellWidth: CW * 0.25, halign: "center" },
      },
      body: jornadas.map((j) => [
        fecha(j.fecha),
        celdaPdf(j.responsable),
        cifra(j.trabajadores),
      ]),
    });

    y = finTabla(doc) + 6;
  }

  return y;
}
