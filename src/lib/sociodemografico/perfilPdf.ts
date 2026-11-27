// ══════════════════════════════════════════════════════════
// Generador PDF — Perfil Sociodemográfico (FT-SST-060)
//
// Presentación según PRC-SST-001 v02: membrete y pie de la plantilla V02,
// títulos de sección en negro, tablas con encabezado Azul Sirius y filas
// alternas, porcentajes con coma decimal y fechas DD/MM/AAAA.
// El cálculo de las estadísticas no cambió.
// ══════════════════════════════════════════════════════════
import { jsPDF } from "jspdf";
import autoTable, { type CellInput } from "jspdf-autotable";
import type { Campana, Respuesta } from "@/modules/sociodemografico/domain/entities";
import {
  RGB,
  formatearFecha,
  formatearFechaHora,
  formatearPorcentaje,
} from "@/lib/documentos/estandar";
import { FORMATOS } from "@/lib/documentos/listadoMaestro";
import {
  MARGEN_X,
  Y_CONTENIDO,
  ESTILO_ETIQUETA,
  anchoContenido,
  aplicarMembreteYPie,
  asegurarEspacio,
  celdaPdf,
  estiloResultado,
  finTabla,
  nuevaPagina,
  opcionesTabla,
  parrafo,
  tablaDatos,
  textoPdf,
  tituloSeccion,
} from "@/lib/documentos/pdf";

const FORMATO = FORMATOS.PERFIL_SOCIODEMOGRAFICO;

// PRC-SST-001 §7.5: primera mención con la razón social completa; las
// siguientes, «Sirius».
const RAZON_SOCIAL = "Sirius Regenerative Solutions S.A.S. ZOMAC";
const EMPRESA = "Sirius";

// ── Etiquetas legibles ────────────────────────────────────
const ETIQUETAS: Record<string, string> = {
  No_binario: "No binario",
  Prefiero_no_decir: "Prefiere no decir",
  Union_libre: "Unión libre",
  "4_o_mas": "4 o más",
  Tecnico_Tecnologo: "Técnico/Tecnólogo",
  Termino_fijo: "Término fijo",
  Termino_indefinido: "Término indefinido",
  Prestacion_servicios: "Prestación de servicios",
  Pirolisis: "Pirólisis",
  Jornada_completa: "Jornada completa",
  Media_jornada: "Media jornada",
  Por_turnos: "Por turnos",
  A_pie: "A pie",
  Bus_Transmilenio: "Bus/TransMilenio",
  Bicicleta: "Bicicleta",
  Moto: "Moto",
  Carro_particular: "Carro particular",
  Ruta_empresa: "Ruta de empresa",
  Menos_30min: "Menos de 30 min",
  "30_60min": "30 a 60 min",
  "1_2horas": "1 a 2 horas",
  Mas_2horas: "Más de 2 horas",
  Familia_amigos: "Familia/amigos",
  Deportes: "Deportes",
  Leer: "Leer",
  Musica: "Música",
  Videojuegos: "Videojuegos",
  Series_peliculas: "Series/películas",
  Actividades_religiosas: "Actividades religiosas",
  Otro: "Otro",
  Si: "Sí",
  No: "No",
  Exfumador: "Exfumador",
  Nunca: "Nunca",
  Ocasionalmente: "Ocasionalmente",
  Frecuentemente: "Frecuentemente",
};

function etiqueta(valor: string | undefined): string {
  if (!valor) return "—";
  return ETIQUETAS[valor] ?? valor.replace(/_/g, " ");
}

function calcularEdad(fechaNacimiento: Date): number {
  const hoy = new Date();
  let edad = hoy.getFullYear() - fechaNacimiento.getFullYear();
  const mes = hoy.getMonth() - fechaNacimiento.getMonth();
  if (mes < 0 || (mes === 0 && hoy.getDate() < fechaNacimiento.getDate())) {
    edad--;
  }
  return edad;
}

interface BuildPdfOptions {
  campana: Campana;
  respuestas: Respuesta[];
  logoBase64?: string | null;
}

interface EstadisticasCampana {
  totalRespuestas: number;
  distribucionGenero: Record<string, number>;
  distribucionEdad: Record<string, number>;
  edadPromedio: number;
  distribucionEstadoCivil: Record<string, number>;
  distribucionEstrato: Record<string, number>;
  distribucionEscolaridad: Record<string, number>;
  distribucionAreaTrabajo: Record<string, number>;
  distribucionTipoContrato: Record<string, number>;
  distribucionMedioTransporte: Record<string, number>;
  distribucionTiempoDesplazamiento: Record<string, number>;
}

export async function generarPdfPerfilSociodemografico(
  options: BuildPdfOptions
): Promise<Buffer> {
  const { campana, respuestas } = options;

  if (respuestas.length === 0) {
    throw new Error("No hay respuestas para generar el informe");
  }

  // Calcular estadísticas
  const stats = calcularEstadisticas(respuestas);

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter", compress: true });

  let y = Y_CONTENIDO;
  y = renderPanelDatos(doc, y, campana, stats);
  y = renderResumenEjecutivo(doc, y, stats);
  y = renderDistribucionDemografica(doc, y, stats);
  y = renderDistribucionLaboral(doc, y, stats);
  y = renderDistribucionMovilidad(doc, y, stats);
  y = renderRegistroIndividual(doc, y, respuestas);
  renderFichasIndividuales(doc, y, respuestas);

  // La campaña va en el título del membrete: queda a la vista en cada hoja.
  aplicarMembreteYPie(doc, FORMATO, {
    titulo: `${FORMATO.titulo} · ${campana.nombre}`,
  });

  return Buffer.from(doc.output("arraybuffer"));
}

// ══════════════════════════════════════════════════════════
// CÁLCULO DE ESTADÍSTICAS
// ══════════════════════════════════════════════════════════

function calcularEstadisticas(respuestas: Respuesta[]): EstadisticasCampana {
  const total = respuestas.length;

  // Distribución por género
  const distribucionGenero: Record<string, number> = {};
  respuestas.forEach(r => {
    const g = r.genero || "No especificado";
    distribucionGenero[g] = (distribucionGenero[g] || 0) + 1;
  });

  // Distribución por edad (rangos)
  const distribucionEdad: Record<string, number> = {
    "18-25": 0,
    "26-35": 0,
    "36-45": 0,
    "46-55": 0,
    "56+": 0,
  };
  let sumaEdades = 0;
  respuestas.forEach(r => {
    const edad = calcularEdad(r.fechaNacimiento);
    sumaEdades += edad;
    if (edad <= 25) distribucionEdad["18-25"]++;
    else if (edad <= 35) distribucionEdad["26-35"]++;
    else if (edad <= 45) distribucionEdad["36-45"]++;
    else if (edad <= 55) distribucionEdad["46-55"]++;
    else distribucionEdad["56+"]++;
  });
  const edadPromedio = Math.round(sumaEdades / total);

  // Distribución por estado civil
  const distribucionEstadoCivil: Record<string, number> = {};
  respuestas.forEach(r => {
    const ec = r.estadoCivil || "No especificado";
    distribucionEstadoCivil[ec] = (distribucionEstadoCivil[ec] || 0) + 1;
  });

  // Distribución por estrato
  const distribucionEstrato: Record<string, number> = {};
  respuestas.forEach(r => {
    const e = r.estrato ? `Estrato ${r.estrato}` : "No especificado";
    distribucionEstrato[e] = (distribucionEstrato[e] || 0) + 1;
  });

  // Distribución por escolaridad
  const distribucionEscolaridad: Record<string, number> = {};
  respuestas.forEach(r => {
    const esc = r.escolaridad || "No especificado";
    distribucionEscolaridad[esc] = (distribucionEscolaridad[esc] || 0) + 1;
  });

  // Distribución por área de trabajo
  const distribucionAreaTrabajo: Record<string, number> = {};
  respuestas.forEach(r => {
    const area = r.areaTrabajo || "No especificado";
    distribucionAreaTrabajo[area] = (distribucionAreaTrabajo[area] || 0) + 1;
  });

  // Distribución por tipo de contrato
  const distribucionTipoContrato: Record<string, number> = {};
  respuestas.forEach(r => {
    const tc = r.tipoContrato || "No especificado";
    distribucionTipoContrato[tc] = (distribucionTipoContrato[tc] || 0) + 1;
  });

  // Distribución por medio de transporte
  const distribucionMedioTransporte: Record<string, number> = {};
  respuestas.forEach(r => {
    const mt = r.medioTransporte || "No especificado";
    distribucionMedioTransporte[mt] = (distribucionMedioTransporte[mt] || 0) + 1;
  });

  // Distribución por tiempo de desplazamiento
  const distribucionTiempoDesplazamiento: Record<string, number> = {};
  respuestas.forEach(r => {
    const td = r.tiempoDesplazamiento || "No especificado";
    distribucionTiempoDesplazamiento[td] = (distribucionTiempoDesplazamiento[td] || 0) + 1;
  });

  return {
    totalRespuestas: total,
    distribucionGenero,
    distribucionEdad,
    edadPromedio,
    distribucionEstadoCivil,
    distribucionEstrato,
    distribucionEscolaridad,
    distribucionAreaTrabajo,
    distribucionTipoContrato,
    distribucionMedioTransporte,
    distribucionTiempoDesplazamiento,
  };
}

// ══════════════════════════════════════════════════════════
// LAYOUT HELPERS
// ══════════════════════════════════════════════════════════

/** Subtítulo de segundo nivel (2.1, 2.2…): negrita negra, PRC-SST-001 §7.2. */
function subtitulo(doc: jsPDF, texto: string, y: number): number {
  y = asegurarEspacio(doc, y, 30);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(...RGB.NEGRO);
  doc.text(textoPdf(texto), MARGEN_X, y + 3.5);
  return y + 6;
}

/**
 * Fecha de calendario (nacimiento, ingreso, cierre). El repositorio la crea con
 * `new Date("YYYY-MM-DD")`, que es medianoche UTC: en Bogotá eso es el día
 * anterior. Se toma la fecha UTC para no restar un día al imprimirla.
 */
function fechaCalendario(d: Date | null | undefined): string {
  if (!d || isNaN(d.getTime())) return "-";
  const esSoloFecha =
    d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  return formatearFecha(esSoloFecha ? d.toISOString().slice(0, 10) : d, "-");
}

/** Nota en cursiva gris auxiliar. */
function nota(doc: jsPDF, texto: string, y: number): number {
  return parrafo(doc, texto, y, { tamano: 8.5, estilo: "italic", color: RGB.GRIS_AUXILIAR });
}

/**
 * Bloque etiqueta/valor de una ficha, con su título como fila de encabezado
 * Azul Sirius (se repite si el bloque continúa en otra hoja).
 */
function tablaFicha(
  doc: jsPDF,
  y: number,
  titulo: string,
  filas: [string, CellInput][],
  anchoEtiqueta = 0.35
): number {
  const CW = anchoContenido(doc);
  y = asegurarEspacio(doc, y, 22);
  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 8.5 }),
    startY: y,
    head: [[{ content: textoPdf(titulo), colSpan: 2, styles: { halign: "left" } }]],
    body: filas.map(([etiqueta, valor]) => [
      { content: textoPdf(etiqueta), styles: ESTILO_ETIQUETA },
      typeof valor === "string" ? celdaPdf(valor) : valor,
    ]),
    columnStyles: {
      0: { cellWidth: CW * anchoEtiqueta },
      1: { cellWidth: CW * (1 - anchoEtiqueta) },
    },
    // Sin franjas: aquí el fondo lo marca la etiqueta, no la fila.
    alternateRowStyles: {},
  });
  return finTabla(doc) + 5;
}

/** Sí/No; la respuesta desfavorable va en negrita (sin colores fuera de §7.1). */
function siNo(valor: boolean, textoSi: string, textoNo: string, desfavorableSiNo = true): CellInput {
  const texto = valor ? textoSi : textoNo;
  return { content: texto, styles: estiloResultado(desfavorableSiNo ? !valor : valor) };
}

// ══════════════════════════════════════════════════════════
// SECCIONES ESTRUCTURALES
// ══════════════════════════════════════════════════════════

function renderPanelDatos(
  doc: jsPDF, y: number, campana: Campana, stats: EstadisticasCampana
): number {
  y = tablaDatos(
    doc,
    [
      ["Empresa", RAZON_SOCIAL],
      ["Campaña", campana.nombre],
      ["Periodo", `${campana.periodo} ${campana.año}`],
      ["Total respuestas", `${stats.totalRespuestas} colaboradores`],
      ["Estado", campana.estado],
      ["Fecha de cierre", fechaCalendario(campana.fechaCierre)],
      ["Generado", formatearFecha(new Date(), "-")],
      ["Edad promedio", `${stats.edadPromedio} años`],
    ],
    y,
    { tamano: 8.5 }
  );
  return y + 4;
}

// ══════════════════════════════════════════════════════════
// SECCIONES DE CONTENIDO
// ══════════════════════════════════════════════════════════

function renderResumenEjecutivo(doc: jsPDF, y: number, stats: EstadisticasCampana): number {
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "1. RESUMEN EJECUTIVO", y);

  y = parrafo(doc,
    `El presente perfil sociodemográfico caracteriza a la población trabajadora de ${EMPRESA}, ` +
    `con un total de ${stats.totalRespuestas} colaboradores evaluados. Este documento constituye ` +
    `una herramienta fundamental para el diseño e implementación de programas de prevención de riesgos ` +
    `laborales específicos, adaptados al perfil real de la organización, en cumplimiento de la ` +
    `Resolución 0312 de 2019 y los estándares del Sistema de Gestión de Seguridad y Salud en el Trabajo (SG-SST).`,
    y);
  y += 1;

  // Panel de indicadores clave
  y = tablaFicha(doc, y, "Indicadores clave", [
    ["Total de colaboradores evaluados", `${stats.totalRespuestas}`],
    ["Edad promedio de la población", `${stats.edadPromedio} años`],
    ["Distribución por género", formatearDistribucion(stats.distribucionGenero)],
    ["Nivel educativo predominante", obtenerMayoritario(stats.distribucionEscolaridad)],
    ["Área de trabajo principal", obtenerMayoritario(stats.distribucionAreaTrabajo)],
  ], 0.4);

  return y + 2;
}

function renderDistribucionDemografica(doc: jsPDF, y: number, stats: EstadisticasCampana): number {
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "2. CARACTERIZACIÓN DEMOGRÁFICA", y);

  y = subtitulo(doc, "2.1. Distribución por género", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionGenero, stats.totalRespuestas);

  y = subtitulo(doc, "2.2. Distribución por rangos de edad", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionEdad, stats.totalRespuestas);

  y = subtitulo(doc, "2.3. Estado civil", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionEstadoCivil, stats.totalRespuestas);

  y = subtitulo(doc, "2.4. Estrato socioeconómico", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionEstrato, stats.totalRespuestas);

  return y + 4;
}

function renderDistribucionLaboral(doc: jsPDF, y: number, stats: EstadisticasCampana): number {
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "3. CARACTERIZACIÓN LABORAL", y);

  y = subtitulo(doc, "3.1. Nivel de escolaridad", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionEscolaridad, stats.totalRespuestas);

  y = subtitulo(doc, "3.2. Distribución por área de trabajo", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionAreaTrabajo, stats.totalRespuestas);

  y = subtitulo(doc, "3.3. Tipo de contrato", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionTipoContrato, stats.totalRespuestas);

  return y + 4;
}

function renderDistribucionMovilidad(doc: jsPDF, y: number, stats: EstadisticasCampana): number {
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "4. MOVILIDAD Y DESPLAZAMIENTO", y);

  y = nota(doc,
    "El análisis de la movilidad permite identificar factores de riesgo asociados al desplazamiento " +
    "casa-trabajo, fundamentales para el diseño de estrategias de prevención de accidentes in itinere.",
    y);

  y = subtitulo(doc, "4.1. Medio de transporte principal", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionMedioTransporte, stats.totalRespuestas);

  y = subtitulo(doc, "4.2. Tiempo de desplazamiento (ida)", y);
  y = renderTablaDistribucion(doc, y, stats.distribucionTiempoDesplazamiento, stats.totalRespuestas);

  return y + 4;
}

function renderRegistroIndividual(doc: jsPDF, y: number, respuestas: Respuesta[]): number {
  y = asegurarEspacio(doc, y, 60);
  y = tituloSeccion(doc, "5. REGISTRO INDIVIDUAL DE COLABORADORES", y);

  y = nota(doc,
    "A continuación se presenta el registro detallado de cada colaborador evaluado, conforme a la " +
    "Resolución 2346 de 2007 sobre evaluaciones médicas ocupacionales y el manejo de información confidencial.",
    y);

  // Tabla resumen
  const datosTabla = respuestas.map((r, index) => [
    (index + 1).toString(),
    celdaPdf(r.nombreCompleto),
    calcularEdad(r.fechaNacimiento).toString(),
    celdaPdf(etiqueta(r.genero)),
    celdaPdf(etiqueta(r.estadoCivil)),
    celdaPdf(r.municipioResidencia),
    celdaPdf(r.estrato),
    celdaPdf(etiqueta(r.escolaridad)),
    celdaPdf(etiqueta(r.areaTrabajo)),
    celdaPdf(r.cargo),
  ]);

  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 7.5 }),
    startY: y,
    columnStyles: {
      0: { cellWidth: 8, halign: "center" },
      1: { cellWidth: 31 },
      2: { cellWidth: 10, halign: "center" },
      3: { cellWidth: 16, halign: "center" },
      4: { cellWidth: 17, halign: "center" },
      5: { cellWidth: 22 },
      6: { cellWidth: 11, halign: "center" },
      7: { cellWidth: 28 },
      8: { cellWidth: 18 },
      9: { cellWidth: 24.9 },
    },
    head: [["N.º", "Nombre completo", "Edad", "Género", "Estado civil", "Municipio", "Estrato", "Escolaridad", "Área", "Cargo"]],
    body: datosTabla,
  });

  return finTabla(doc) + 8;
}

function renderFichasIndividuales(doc: jsPDF, y: number, respuestas: Respuesta[]): number {
  y = asegurarEspacio(doc, y, 40);
  y = tituloSeccion(doc, "6. FICHAS INDIVIDUALES DETALLADAS", y);

  y = nota(doc,
    "A continuación se presenta la información detallada y completa de cada colaborador evaluado, " +
    "incluyendo datos demográficos, laborales, de salud, hábitos y movilidad. Esta información es " +
    "confidencial y de uso exclusivo para el diseño de programas de prevención en el marco del SG-SST.",
    y);

  respuestas.forEach((resp, index) => {
    // Nueva página para cada colaborador
    y = nuevaPagina(doc);

    // Encabezado de la ficha
    y = tituloSeccion(
      doc,
      `Ficha ${index + 1} de ${respuestas.length}: ${resp.nombreCompleto.toUpperCase()}`,
      y,
      { tamano: 10.5 }
    );
    y += 1;

    // 1. Datos personales
    y = tablaFicha(doc, y, "1. DATOS PERSONALES", [
      ["Nombre completo", resp.nombreCompleto],
      ["Número de documento", resp.numeroDocumento],
      ["Fecha de nacimiento", fechaCalendario(resp.fechaNacimiento)],
      ["Edad", `${calcularEdad(resp.fechaNacimiento)} años`],
      ["Género", etiqueta(resp.genero)],
      ["Estado civil", etiqueta(resp.estadoCivil)],
    ]);

    // 2. Vivienda y situación socioeconómica
    y = tablaFicha(doc, y, "2. VIVIENDA Y SITUACIÓN SOCIOECONÓMICA", [
      ["Municipio de residencia", resp.municipioResidencia],
      ["Estrato socioeconómico", resp.estrato ? `Estrato ${resp.estrato}` : ""],
      ["Tipo de vivienda", etiqueta(resp.tipoVivienda)],
      ["Personas a cargo", etiqueta(resp.personasACargo)],
    ]);

    // 3. Educación y formación
    const datosEducacion: [string, CellInput][] = [
      ["Nivel de escolaridad", etiqueta(resp.escolaridad)],
      ["¿Estudia actualmente?", resp.estudiandoActualmente ? "Sí" : "No"],
    ];
    if (resp.estudiandoActualmente && resp.carreraActual) {
      datosEducacion.push(["Programa que cursa", resp.carreraActual]);
    }
    y = tablaFicha(doc, y, "3. EDUCACIÓN Y FORMACIÓN", datosEducacion);

    // 4. Información laboral
    const datosLaborales: [string, CellInput][] = [
      ["Área de trabajo", etiqueta(resp.areaTrabajo)],
      ["Cargo", resp.cargo],
      ["Tipo de contrato", etiqueta(resp.tipoContrato)],
      ["Fecha de ingreso a Sirius", fechaCalendario(resp.fechaIngresoSirius)],
      ["Jornada/turno de trabajo", etiqueta(resp.turnoTrabajo)],
      ["¿Tiene otro empleo?", resp.otroEmpleo ? "Sí" : "No"],
    ];
    if (resp.otroEmpleo && resp.descripcionOtroEmpleo) {
      datosLaborales.push(["Descripción del otro empleo", resp.descripcionOtroEmpleo]);
    }
    y = tablaFicha(doc, y, "4. INFORMACIÓN LABORAL", datosLaborales);

    // 5. Condiciones de salud
    const datosSalud: [string, CellInput][] = [
      ["¿Enfermedad crónica diagnosticada?", resp.enfermedadCronica ? "Sí" : "No"],
    ];
    if (resp.enfermedadCronica && resp.cualEnfermedadCronica) {
      datosSalud.push(["Enfermedad(es) crónica(s)", resp.cualEnfermedadCronica]);
    }
    datosSalud.push(["¿Tiene alguna discapacidad?", resp.discapacidad ? "Sí" : "No"]);
    if (resp.discapacidad && resp.cualDiscapacidad) {
      datosSalud.push(["Tipo de discapacidad", resp.cualDiscapacidad]);
    }
    datosSalud.push(["¿Tratamiento médico actual?", resp.tratamientoMedico ? "Sí" : "No"]);
    if (resp.tratamientoMedico && resp.descripcionTratamiento) {
      datosSalud.push(["Descripción del tratamiento", resp.descripcionTratamiento]);
    }
    datosSalud.push(["¿Accidentes de trabajo previos?", resp.accidentesTrabajoPrevios ? "Sí" : "No"]);
    if (resp.accidentesTrabajoPrevios && resp.descripcionAccidentes) {
      datosSalud.push(["Descripción de accidentes", resp.descripcionAccidentes]);
    }
    datosSalud.push(["¿Enfermedad laboral diagnosticada?", resp.enfermedadLaboralPrevia ? "Sí" : "No"]);
    if (resp.enfermedadLaboralPrevia && resp.descripcionEnfLaboral) {
      datosSalud.push(["Descripción enfermedad laboral", resp.descripcionEnfLaboral]);
    }
    y = tablaFicha(doc, y, "5. CONDICIONES DE SALUD", datosSalud);

    // 6. Hábitos y estilo de vida
    const datosHabitos: [string, CellInput][] = [
      ["¿Fuma?", etiqueta(resp.fuma)],
      ["Consumo de alcohol", etiqueta(resp.alcohol)],
      ["¿Practica deporte?", resp.practicaDeporte ? "Sí" : "No"],
    ];
    if (resp.practicaDeporte && resp.cualDeporte) {
      datosHabitos.push(["Deporte(s) que practica", resp.cualDeporte]);
    }
    datosHabitos.push([
      "Actividades en tiempo libre",
      resp.tiempoLibre.map((t) => etiqueta(t)).join(", "),
    ]);
    if (resp.tiempoLibre.includes("Otro") && resp.descripcionOtroTiempoLibre) {
      datosHabitos.push(["Otra actividad especificada", resp.descripcionOtroTiempoLibre]);
    }
    y = tablaFicha(doc, y, "6. HÁBITOS Y ESTILO DE VIDA", datosHabitos);

    // 7. Transporte y movilidad
    y = tablaFicha(doc, y, "7. TRANSPORTE Y MOVILIDAD", [
      ["Medio de transporte principal", etiqueta(resp.medioTransporte)],
      ["Tiempo de desplazamiento (ida)", etiqueta(resp.tiempoDesplazamiento)],
    ]);

    // 8. Consentimiento y declaraciones
    y = tablaFicha(doc, y, "8. CONSENTIMIENTO Y DECLARACIONES", [
      [
        "Acepta política de tratamiento de datos personales (Ley 1581 de 2012)",
        siNo(resp.aceptaPoliticaDatos, "Aceptado", "No aceptado"),
      ],
      [
        "Declara que la información es veraz y completa",
        siNo(resp.firmaVeracidad, "Declarado", "No declarado"),
      ],
      ["Fecha de respuesta", formatearFechaHora(resp.createdTime, "-")],
    ], 0.5);

    // Nota de confidencialidad al final de cada ficha
    const CW = anchoContenido(doc);
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7.5);
    const textoConf = doc.splitTextToSize(
      textoPdf(
        "CONFIDENCIAL: Esta información es de carácter privado y está protegida por la Ley 1581 de 2012 (Habeas Data). " +
        "Su uso está restringido exclusivamente para fines del Sistema de Gestión de Seguridad y Salud en el Trabajo (SG-SST) " +
        "de Sirius Regenerative Solutions S.A.S. ZOMAC. Prohibida su divulgación a terceros no autorizados."
      ),
      CW - 6
    ) as string[];
    const altoConf = textoConf.length * 3.4 + 4;
    y = asegurarEspacio(doc, y, altoConf);
    doc.setFillColor(...RGB.AZUL_FILA_PAR);
    doc.setDrawColor(...RGB.GRIS_CLARO);
    doc.setLineWidth(0.2);
    doc.rect(MARGEN_X, y, CW, altoConf, "FD");
    doc.setTextColor(...RGB.GRIS_AUXILIAR);
    doc.text(textoConf, MARGEN_X + 3, y + 4.4);
    y += altoConf;
  });

  return y;
}

// ══════════════════════════════════════════════════════════
// HELPERS PARA TABLAS DE DISTRIBUCIÓN
// ══════════════════════════════════════════════════════════

function renderTablaDistribucion(
  doc: jsPDF, y: number,
  distribucion: Record<string, number>, total: number
): number {
  const entradas = Object.entries(distribucion)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);

  if (entradas.length === 0) {
    return nota(doc, "Sin datos registrados.", y);
  }

  const CW = anchoContenido(doc);
  autoTable(doc, {
    ...opcionesTabla(doc, { tamano: 8.5 }),
    startY: y,
    columnStyles: {
      0: { cellWidth: CW * 0.60 },
      1: { cellWidth: CW * 0.20, halign: "center" },
      2: { cellWidth: CW * 0.20, halign: "center", fontStyle: "bold" },
    },
    head: [["Categoría", "Cantidad", "Porcentaje"]],
    body: entradas.map(([clave, valor]) => [
      celdaPdf(etiqueta(clave)),
      valor.toString(),
      formatearPorcentaje((valor / total) * 100, 1, "-"),
    ]),
  });

  return finTabla(doc) + 5;
}

// ══════════════════════════════════════════════════════════
// UTILIDADES
// ══════════════════════════════════════════════════════════

function formatearDistribucion(dist: Record<string, number>): string {
  const entradas = Object.entries(dist).sort((a, b) => b[1] - a[1]);
  if (entradas.length === 0) return "Sin datos";
  return entradas.map(([k, v]) => `${etiqueta(k)}: ${v}`).join(", ");
}

function obtenerMayoritario(dist: Record<string, number>): string {
  const entradas = Object.entries(dist).sort((a, b) => b[1] - a[1]);
  if (entradas.length === 0) return "Sin datos";
  const [clave, valor] = entradas[0];
  const total = Object.values(dist).reduce((a, b) => a + b, 0);
  return `${etiqueta(clave)} (${formatearPorcentaje((valor / total) * 100, 1, "-")})`;
}
