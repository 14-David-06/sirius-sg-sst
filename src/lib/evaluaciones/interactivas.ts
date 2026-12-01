/**
 * Evaluaciones interactivas
 *
 * Capacitaciones hechas en HTML (escenas, juego de inspección, micro-retos y
 * un quiz final) que se presentan como fueron diseñadas. El HTML vive en
 * `public/evaluaciones/` (sus fotos, optimizadas, en `img/`; su motor de quiz,
 * intacto) y se abre en un iframe del mismo origen;
 * al cargar, se le inyecta un puente que escucha su quiz final y le pasa las
 * respuestas a la app, que las guarda como cualquier evaluación
 * (Evaluaciones Aplicadas + Respuestas Evaluación).
 *
 * La plantilla de Airtable se reconoce por su código. Sus preguntas del banco
 * son copia exacta del arreglo `QZ` del HTML y las crea
 * `npm run evaluacion:interactiva` (scripts/habilitar-evaluacion-interactiva.ts).
 *
 * Este archivo no lee variables de entorno: lo importan el cliente, la API y
 * el script.
 */

export interface DefinicionEvaluacionInteractiva {
  /** Código Plantilla en Airtable */
  codigo: string;
  /** Ruta pública del HTML, siempre bajo /evaluaciones/ */
  archivo: string;
  /** Imagen de la tarjeta en la lista de evaluaciones */
  portada: string;
  /** Qué trae la capacitación, en una línea */
  resumen: string;
  nombre: string;
  descripcion: string;
  /** Prefijo del Código Pregunta en el banco: PRG-NOV-VIAL → PRG-NOV-VIAL-001 */
  prefijoPreguntas: string;
  /** Categoría del banco de preguntas (singleSelect, sin typecast) */
  categoriaBanco: string;
}

export const EVALUACIONES_INTERACTIVAS: readonly DefinicionEvaluacionInteractiva[] = [
  {
    codigo: "PLNT-NOV-2026-VIAL",
    archivo: "/evaluaciones/mision-llegar-seguro.html",
    portada: "/evaluaciones/img/vial/escena-lluvia.webp",
    resumen: "5 escenas de decisión · protocolo vial · quiz de 8 preguntas",
    nombre: "Misión: Llegar Seguro — Seguridad vial laboral",
    descripcion:
      "Capacitación interactiva de seguridad vial (CAP-1.21): cinco escenas de decisión en la vía a " +
      "Guaicaramo, protocolo vial Sirius y quiz final de ocho preguntas. Se califica el quiz final.",
    prefijoPreguntas: "PRG-NOV-VIAL",
    categoriaBanco: "SST General",
  },
  {
    codigo: "PLNT-NOV-2026-5S",
    archivo: "/evaluaciones/guardian-del-orden.html",
    portada: "/evaluaciones/img/5s/inspeccion.webp",
    resumen: "5 prácticas de orden · inspección de 8 peligros · quiz de 8 preguntas",
    nombre: "Operación 5S: Guardián del Orden — Riesgo locativo",
    descripcion:
      "Capacitación interactiva de riesgo locativo y las 5 prácticas de orden (campaña «Orden visible, " +
      "trabajo seguro»): micro-retos, inspección fotográfica de ocho peligros y quiz final de ocho " +
      "preguntas. Se califica el quiz final.",
    prefijoPreguntas: "PRG-NOV-5S",
    categoriaBanco: "SST General",
  },
];

export function evaluacionInteractivaPorCodigo(
  codigo: string | null | undefined
): DefinicionEvaluacionInteractiva | null {
  if (!codigo) return null;
  return EVALUACIONES_INTERACTIVAS.find((e) => e.codigo === codigo) ?? null;
}

// ── Puente con el HTML ───────────────────────────────────────────────

export const FUENTE_PUENTE = "sirius-evaluacion-interactiva";

/** Una respuesta del quiz final, tal como la vio la persona en el HTML. */
export interface RespuestaInteractiva {
  /** Posición de la pregunta en el quiz (1-based) */
  orden: number;
  texto: string;
  respuesta: string;
  correcta: string;
  esCorrecta: boolean;
}

export type MensajePuente =
  | { fuente: typeof FUENTE_PUENTE; tipo: "listo"; totalPreguntas: number }
  | { fuente: typeof FUENTE_PUENTE; tipo: "incompatible" }
  | {
      fuente: typeof FUENTE_PUENTE;
      tipo: "resultado";
      respuestas: RespuestaInteractiva[];
      correctas: number;
      total: number;
    };

/**
 * Script que se inserta en el documento del iframe cuando termina de cargar.
 *
 * Las capacitaciones interactivas de Sirius comparten el mismo motor de quiz:
 * el arreglo `QZ` ({q, opts, ok, exp}), los contadores `cQ`/`qScore` y las
 * funciones globales `initQuiz`, `ansQ(idx)` y `showResult()`. El puente
 * envuelve esas funciones —el HTML sigue haciendo exactamente lo mismo— y al
 * mostrar el resultado le envía a la página las ocho respuestas.
 *
 * Un script clásico insertado en el documento comparte el ámbito global del
 * HTML, así que ve las `const`/`let` del quiz y puede reasignar sus funciones.
 * Si falta alguna pieza avisa `incompatible` en vez de fallar en silencio.
 */
export const PUENTE_JS = `(function () {
  var FUENTE = ${JSON.stringify(FUENTE_PUENTE)};
  function enviar(mensaje) {
    mensaje.fuente = FUENTE;
    try { window.parent.postMessage(mensaje, window.location.origin); } catch (e) {}
  }
  if (window.__puenteEvaluacionSirius) return;
  if (typeof QZ === "undefined" || !Array.isArray(QZ) || QZ.length === 0 ||
      typeof ansQ !== "function" || typeof showResult !== "function" ||
      typeof initQuiz !== "function") {
    enviar({ tipo: "incompatible" });
    return;
  }
  window.__puenteEvaluacionSirius = true;

  var respuestas = [];
  var initOriginal = initQuiz, ansOriginal = ansQ, resultadoOriginal = showResult;

  initQuiz = function () {
    respuestas = [];
    return initOriginal.apply(this, arguments);
  };

  ansQ = function (idx) {
    try {
      var q = QZ[cQ];
      if (q && !respuestas[cQ]) {
        respuestas[cQ] = {
          orden: cQ + 1,
          texto: String(q.q),
          respuesta: String(q.opts[idx]),
          correcta: String(q.opts[q.ok]),
          esCorrecta: idx === q.ok
        };
      }
    } catch (e) {}
    return ansOriginal.apply(this, arguments);
  };

  showResult = function () {
    var r = resultadoOriginal.apply(this, arguments);
    var lista = [];
    for (var i = 0; i < respuestas.length; i++) if (respuestas[i]) lista.push(respuestas[i]);
    var correctas = 0;
    for (var j = 0; j < lista.length; j++) if (lista[j].esCorrecta) correctas++;
    enviar({ tipo: "resultado", respuestas: lista, correctas: correctas, total: QZ.length });
    return r;
  };

  enviar({ tipo: "listo", totalPreguntas: QZ.length });
})();`;
