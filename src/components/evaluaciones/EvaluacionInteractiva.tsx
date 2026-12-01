"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle, XCircle, Loader2, AlertTriangle, RotateCcw, ChevronRight, X } from "lucide-react";
import {
  FUENTE_PUENTE,
  PUENTE_JS,
  type MensajePuente,
  type RespuestaInteractiva,
} from "@/lib/evaluaciones/interactivas";

export interface ResultadoRegistrado {
  estado: "Aprobada" | "No Aprobada";
  porcentaje: number;
  puntajeMinimo: number;
}

interface Props {
  /** Ruta pública del HTML (/evaluaciones/…) */
  src: string;
  titulo: string;
  nombres: string;
  intentosPermitidos: number;
  /** Número del intento con el que arranca (intentos ya hechos + 1) */
  intentoInicial: number;
  /** Guarda el resultado del quiz; lanza un Error con mensaje legible si falla. */
  registrar: (datos: {
    respuestas: RespuestaInteractiva[];
    tiempoMin: number;
    intento: number;
  }) => Promise<ResultadoRegistrado>;
  /** Tras aprobar o agotar los intentos */
  onContinuar: () => void;
  /** Solo donde se permite salir sin terminar (dashboard) */
  onSalir?: () => void;
}

type Estado =
  | "jugando"
  | "registrando"
  | "aprobada"
  | "no-aprobada"
  | "sin-intentos"
  | "error"
  | "incompatible";

/**
 * Presenta una capacitación interactiva a pantalla completa, sin tocar su
 * HTML, y registra el quiz final como intento de la evaluación.
 * Ver src/lib/evaluaciones/interactivas.ts.
 */
export default function EvaluacionInteractiva({
  src,
  titulo,
  nombres,
  intentosPermitidos,
  intentoInicial,
  registrar,
  onContinuar,
  onSalir,
}: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const inicioRef = useRef(0); // se fija en cada carga del HTML
  const estadoRef = useRef<Estado>("jugando");
  const [estado, setEstadoState] = useState<Estado>("jugando");
  const [intento, setIntento] = useState(intentoInicial);
  const intentoRef = useRef(intentoInicial);
  const [resultado, setResultado] = useState<ResultadoRegistrado | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  // Respuestas cuyo envío falló: se pueden reenviar sin repetir la capacitación
  const [pendiente, setPendiente] = useState<RespuestaInteractiva[] | null>(null);

  const setEstado = (e: Estado) => {
    estadoRef.current = e;
    setEstadoState(e);
  };

  // Mientras la capacitación ocupa la pantalla, la página de fondo no se desplaza.
  useEffect(() => {
    const overflowPrevio = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflowPrevio;
    };
  }, []);

  // Siempre la versión vigente de `registrar` (el listener de mensajes vive mientras dure el iframe)
  const registrarRef = useRef(registrar);
  useEffect(() => {
    registrarRef.current = registrar;
  });

  const enviar = async (respuestas: RespuestaInteractiva[]) => {
    setPendiente(respuestas);
    setEstado("registrando");
    try {
      const tiempoMin = Math.max(0, Math.round((Date.now() - inicioRef.current) / 60000));
      const r = await registrarRef.current({ respuestas, tiempoMin, intento: intentoRef.current });
      setPendiente(null);
      setResultado(r);
      if (r.estado === "Aprobada") {
        setEstado("aprobada");
      } else if (intentoRef.current >= intentosPermitidos) {
        setEstado("sin-intentos");
      } else {
        intentoRef.current += 1;
        setIntento(intentoRef.current);
        setEstado("no-aprobada");
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "No se pudo registrar el resultado.");
      setEstado("error");
    }
  };

  const enviarRef = useRef(enviar);
  useEffect(() => {
    enviarRef.current = enviar;
  });

  // Mensajes del puente (solo de este iframe y del mismo origen)
  useEffect(() => {
    const alRecibir = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const msg = ev.data as MensajePuente | undefined;
      if (!msg || msg.fuente !== FUENTE_PUENTE) return;

      if (msg.tipo === "incompatible") {
        console.error(`[EvaluacionInteractiva] ${src} no expone el motor de quiz esperado.`);
        setEstado("incompatible");
        return;
      }
      if (msg.tipo === "resultado") {
        // Repetir la capacitación después de aprobar (o sin intentos) no crea otro registro.
        if (estadoRef.current !== "jugando") return;
        if (!Array.isArray(msg.respuestas) || msg.respuestas.length === 0) {
          setErrorMsg("No se capturaron las respuestas del quiz. Repite la capacitación.");
          setPendiente(null);
          setEstado("error");
          return;
        }
        void enviarRef.current(msg.respuestas);
      }
    };
    window.addEventListener("message", alRecibir);
    return () => window.removeEventListener("message", alRecibir);
  }, [src]);

  // Cada carga del HTML (también "Repetir capacitación") recibe el puente de nuevo.
  const alCargar = () => {
    const win = iframeRef.current?.contentWindow;
    if (!win || win.location.href === "about:blank") return;
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.body) {
      setEstado("incompatible");
      return;
    }
    inicioRef.current = Date.now();
    if (estadoRef.current === "no-aprobada") setEstado("jugando");
    const script = doc.createElement("script");
    script.textContent = PUENTE_JS;
    doc.body.appendChild(script);
  };

  const repetir = () => {
    setEstado("jugando");
    iframeRef.current?.contentWindow?.location.reload();
  };

  const pct = (n: number) => `${Number(n).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`;

  const panel = (() => {
    switch (estado) {
      case "jugando":
        return null;
      case "registrando":
        return (
          <div className="flex items-center justify-center gap-2 text-sm text-slate-200">
            <Loader2 className="w-4 h-4 animate-spin" /> Registrando tu resultado…
          </div>
        );
      case "aprobada":
        return (
          <div className="flex items-center gap-3">
            <CheckCircle className="w-6 h-6 text-emerald-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-white">Evaluación aprobada · {pct(resultado!.porcentaje)}</p>
              <p className="text-xs text-slate-400">Tu resultado quedó registrado en el SG-SST.</p>
            </div>
            <button
              onClick={onContinuar}
              className="shrink-0 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-500 flex items-center gap-1"
            >
              Continuar <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        );
      case "no-aprobada":
        return (
          <div className="flex items-center gap-3">
            <XCircle className="w-6 h-6 text-rose-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-white">
                No aprobada · {pct(resultado!.porcentaje)} (mínimo {resultado!.puntajeMinimo} %)
              </p>
              <p className="text-xs text-slate-400">
                Te {intentosPermitidos - intento + 1 === 1 ? "queda 1 intento" : `quedan ${intentosPermitidos - intento + 1} intentos`}.
              </p>
            </div>
            <button
              onClick={repetir}
              className="shrink-0 px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold hover:bg-slate-200 flex items-center gap-1"
            >
              <RotateCcw className="w-4 h-4" /> Intentar de nuevo
            </button>
          </div>
        );
      case "sin-intentos":
        return (
          <div className="flex items-center gap-3">
            <XCircle className="w-6 h-6 text-rose-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-white">No aprobada · {pct(resultado!.porcentaje)}</p>
              <p className="text-xs text-slate-400">Ya usaste los {intentosPermitidos} intentos. Tu resultado quedó registrado.</p>
            </div>
            <button
              onClick={onContinuar}
              className="shrink-0 px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold hover:bg-slate-200 flex items-center gap-1"
            >
              Continuar <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        );
      case "error":
        return (
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0" />
            <p className="flex-1 min-w-0 text-sm text-slate-200">{errorMsg}</p>
            {pendiente ? (
              <button
                onClick={() => void enviar(pendiente)}
                className="shrink-0 px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold hover:bg-slate-200"
              >
                Reintentar envío
              </button>
            ) : (
              <button
                onClick={repetir}
                className="shrink-0 px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold hover:bg-slate-200"
              >
                Repetir
              </button>
            )}
          </div>
        );
      case "incompatible":
        return (
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-400 shrink-0" />
            <p className="flex-1 min-w-0 text-sm text-slate-200">
              Esta capacitación no se pudo conectar con el registro de evaluaciones. Avísale al responsable de SST.
            </p>
            <button
              onClick={onSalir ?? onContinuar}
              className="shrink-0 px-4 py-2.5 rounded-xl bg-white text-slate-900 text-sm font-semibold hover:bg-slate-200"
            >
              Volver
            </button>
          </div>
        );
    }
  })();

  // Solo se monta en el cliente (tras pulsar «Iniciar»), así que document.body existe.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#161B22]">
      <div className="h-10 shrink-0 flex items-center gap-3 px-4 border-b border-white/10 bg-[#0F1318] text-xs">
        <span className="text-slate-400 truncate">
          Evaluación de <span className="font-semibold text-slate-200">{nombres}</span>
          <span className="hidden sm:inline"> · {titulo}</span>
        </span>
        <span className="ml-auto shrink-0 text-slate-500">
          Intento {Math.min(intento, intentosPermitidos)}/{intentosPermitidos}
        </span>
        {onSalir && (
          <button
            onClick={onSalir}
            className="shrink-0 flex items-center gap-1 text-slate-400 hover:text-white"
            aria-label="Salir de la evaluación"
          >
            <X className="w-4 h-4" /> Salir
          </button>
        )}
      </div>
      <iframe
        ref={iframeRef}
        src={src}
        title={titulo}
        onLoad={alCargar}
        className="flex-1 w-full border-0 bg-[#161B22]"
      />
      {panel && (
        <div className="shrink-0 border-t border-white/10 bg-[#0F1318] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="max-w-2xl mx-auto">{panel}</div>
        </div>
      )}
    </div>,
    document.body
  );
}
