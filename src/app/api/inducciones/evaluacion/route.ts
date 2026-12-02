// ══════════════════════════════════════════════════════════
// /api/inducciones/evaluacion — Evaluación de Inducción y/o Reinducción
// SIRIUS REGENERATIVE SOLUTIONS S.A.S. ZOMAC
//
// Ruta pública (la usa el enlace de firma): exige induccionId + idEmpleadoCore
// y que coincidan con el registro.
//
// GET  → preguntas (sin respuesta correcta) y si la evaluación ya se aprobó.
//        Aprobada no se vuelve a ofrecer.
// POST → recibe las respuestas, califica en el servidor y guarda puntaje,
//        estado y el detalle (`Detalle_Evaluacion`) en el registro.
//
// El banco y la calificación están en `src/lib/inducciones/evaluacion.ts`.
// ══════════════════════════════════════════════════════════

import { NextRequest, NextResponse } from "next/server";
import { induccionesRepository } from "@/infrastructure/repositories/airtableInduccionesRepository";
import {
  PLANTILLA_INDUCCION,
  calificarEvaluacionInduccion,
  preguntasParaCliente,
  type ResultadoEvaluacionInduccion,
} from "@/lib/inducciones/evaluacion";

const HORA_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Fecha (AAAA-MM-DD) y hora (HH:MM, 24 h) actuales en Bogotá. */
function ahoraBogota(): { fecha: string; hora: string } {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const p = (tipo: Intl.DateTimeFormatPartTypes) => partes.find((x) => x.type === tipo)?.value ?? "00";
  return { fecha: `${p("year")}-${p("month")}-${p("day")}`, hora: `${p("hour")}:${p("minute")}` };
}

/** Busca la inducción y comprueba que sea del colaborador. */
async function registroDelColaborador(induccionId: string, idEmpleadoCore: string) {
  const registro = await induccionesRepository.obtenerRegistroPorIdInduccion(induccionId);
  if (!registro || !registro.id) {
    return { error: NextResponse.json({ success: false, message: "Inducción no encontrada" }, { status: 404 }) };
  }
  if (registro.idEmpleadoCore !== idEmpleadoCore) {
    return {
      error: NextResponse.json(
        { success: false, message: "El empleado no coincide con la inducción" },
        { status: 403 }
      ),
    };
  }
  return { registro };
}

export async function GET(request: NextRequest) {
  const induccionId = request.nextUrl.searchParams.get("induccionId");
  const idEmpleadoCore = request.nextUrl.searchParams.get("idEmpleadoCore");

  if (!induccionId || !idEmpleadoCore) {
    return NextResponse.json(
      { success: false, message: "induccionId y idEmpleadoCore requeridos" },
      { status: 400 }
    );
  }

  try {
    const { registro, error } = await registroDelColaborador(induccionId, idEmpleadoCore);
    if (error) return error;

    const aprobada = registro.estadoEvaluacion === "Aprobada";
    const plantilla = PLANTILLA_INDUCCION;

    return NextResponse.json({
      success: true,
      pendientes: [
        {
          id: plantilla.id,
          nombre: plantilla.nombre,
          descripcion: plantilla.descripcion,
          tipo: plantilla.tipo,
          puntajeMinimo: plantilla.puntajeMinimo,
          tiempoLimite: plantilla.tiempoLimite,
          intentosPermitidos: plantilla.intentosPermitidos,
          intentosRealizados: 0,
          aprobada,
          puntaje: registro.puntajeEvaluacion ?? null,
          disponible: !aprobada,
        },
      ],
      plantilla,
      preguntas: preguntasParaCliente(process.env.NODE_ENV === "development"),
    });
  } catch (error: any) {
    console.error("[Inducción Eval] Error:", error);
    return NextResponse.json(
      { success: false, message: error.message || "Error interno del servidor" },
      { status: 500 }
    );
  }
}

// POST /api/inducciones/evaluacion
// Califica y guarda el resultado en el registro de inducción
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { induccionId, idEmpleadoCore, respuestas, horaInicio } = body as {
      induccionId?: string;
      idEmpleadoCore?: string;
      respuestas?: Record<string, unknown>;
      horaInicio?: string;
    };

    if (!induccionId || !idEmpleadoCore) {
      return NextResponse.json(
        { success: false, message: "induccionId y idEmpleadoCore son requeridos" },
        { status: 400 }
      );
    }

    // Una pestaña abierta antes de este cambio manda el puntaje ya calculado
    // y no las respuestas: al recargar, el borrador de respuestas se recupera.
    if (!respuestas || typeof respuestas !== "object" || Array.isArray(respuestas)) {
      return NextResponse.json(
        {
          success: false,
          message: "Faltan las respuestas de la evaluación. Recarga la página e intenta de nuevo.",
        },
        { status: 400 }
      );
    }

    const { registro, error } = await registroDelColaborador(induccionId, idEmpleadoCore);
    if (error) return error;

    if (registro.estado === "Completada") {
      return NextResponse.json(
        { success: false, message: "Esta inducción ya fue firmada" },
        { status: 409 }
      );
    }

    if (registro.estadoEvaluacion === "Aprobada") {
      return NextResponse.json(
        { success: false, message: "La evaluación ya fue aprobada" },
        { status: 409 }
      );
    }

    const calificacion = calificarEvaluacionInduccion(respuestas);
    const ahora = ahoraBogota();
    const resultado: ResultadoEvaluacionInduccion = {
      ...calificacion,
      fecha: ahora.fecha,
      horaInicio: typeof horaInicio === "string" && HORA_HHMM.test(horaInicio) ? horaInicio : ahora.hora,
      horaFin: ahora.hora,
      registradaEn: new Date().toISOString(),
    };

    await induccionesRepository.actualizarRegistro(registro.id!, {
      puntajeEvaluacion: resultado.puntaje,
      estadoEvaluacion: resultado.aprobada ? "Aprobada" : "No_Presentada",
      detalleEvaluacion: JSON.stringify(resultado),
    });

    return NextResponse.json({
      success: true,
      message: "Resultado de evaluación guardado",
      data: resultado,
    });
  } catch (error: any) {
    console.error("[Inducción Eval][POST] Error:", error);
    return NextResponse.json(
      { success: false, message: error.message || "Error interno del servidor" },
      { status: 500 }
    );
  }
}
