/**
 * Genera una muestra de cada formato (PDF y Excel) contra Airtable real y la
 * guarda en `scripts/output/formatos/` para revisarla contra el PRC-SST-001.
 *
 *   npm run probar:formatos                 # todos
 *   npm run probar:formatos -- botiquin     # solo los que se nombren
 *
 * Llama a los route handlers directamente (sin levantar el servidor) con un
 * JWT de prueba, igual que `probar-pdf-entregas.ts`. Solo lee de Airtable.
 */
import fs from "fs";
import path from "path";
import { config } from "dotenv";
import { NextRequest } from "next/server";

config({ path: ".env.local" });

const SALIDA = path.join(process.cwd(), "scripts", "output", "formatos");
const BASE = "http://localhost:3000";

type Handler = (req: NextRequest) => Promise<Response | undefined | null>;

interface Muestra {
  nombre: string;
  generar: (galleta: string) => Promise<Response | undefined | null>;
}

function get(ruta: string, galleta: string): NextRequest {
  return new NextRequest(`${BASE}${ruta}`, { headers: { Cookie: `auth_token=${galleta}` } });
}

function post(ruta: string, cuerpo: unknown, galleta: string): NextRequest {
  return new NextRequest(`${BASE}${ruta}`, {
    method: "POST",
    body: JSON.stringify(cuerpo),
    headers: { "Content-Type": "application/json", Cookie: `auth_token=${galleta}` },
  });
}

async function handler(modulo: string, metodo: "GET" | "POST"): Promise<Handler> {
  const m = await import(modulo);
  return m[metodo] as Handler;
}

const mesActual = new Date().toISOString().slice(0, 7);
const EVENTO_EVAL = process.env.MUESTRA_EVENTO_EVAL || "recB36mbXfVNOvf7u";

type Registro = { id: string; fields: Record<string, unknown> };

/** Registros más recientes de una tabla SG-SST (solo lectura). */
async function recientes(
  tabla: (c: SGSST) => string,
  campoFecha: (c: SGSST) => string,
  cuantos = 1
): Promise<Registro[]> {
  const { airtableSGSSTConfig: c, getSGSSTUrl, getSGSSTHeaders } = await import(
    "../src/infrastructure/config/airtableSGSST"
  );
  const q = new URLSearchParams({
    returnFieldsByFieldId: "true",
    "sort[0][field]": campoFecha(c),
    "sort[0][direction]": "desc",
    maxRecords: String(cuantos),
  });
  const r = await fetch(`${getSGSSTUrl(tabla(c))}?${q}`, { headers: getSGSSTHeaders() });
  if (!r.ok) throw new Error(`Airtable ${r.status} al buscar la muestra`);
  return ((await r.json()).records || []) as Registro[];
}
type SGSST = typeof import("../src/infrastructure/config/airtableSGSST").airtableSGSSTConfig;

// Sin id, las rutas de inspecciones específicas toman la primera inspección.
const MUESTRAS: Muestra[] = [
  // ── Inspecciones (PDF) ─────────────────────────────────
  {
    nombre: "botiquin",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-botiquin/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-botiquin/exportar-pdf", {}, g)
      ),
  },
  {
    nombre: "extintor",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-extintor/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-extintor/exportar-pdf", {}, g)
      ),
  },
  {
    nombre: "camilla",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-camilla/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-camilla/exportar-pdf", {}, g)
      ),
  },
  {
    nombre: "kit-derrames",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-kit-derrames/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-kit-derrames/exportar-pdf", {}, g)
      ),
  },
  {
    // Sin id toma la inspección más reciente.
    nombre: "equipos-pdf",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-equipos/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-equipos/exportar-pdf", {}, g)
      ),
  },
  {
    nombre: "equipos-pdf-extintor",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-equipos/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-equipos/exportar-pdf", { categoria: "Extintor" }, g)
      ),
  },
  {
    nombre: "areas-pdf",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-areas/exportar-pdf/route", "POST"))(
        post("/api/inspecciones-areas/exportar-pdf", {}, g)
      ),
  },

  // ── Inspecciones y asistencia (Excel) ──────────────────
  {
    // Evento reciente que tenga asistentes.
    nombre: "asistencia",
    generar: async (g) => {
      const eventos = await recientes((c) => c.eventosCapacitacionTableId, (c) => c.eventosCapacitacionFields.FECHA, 15);
      const { airtableSGSSTConfig: c } = await import("../src/infrastructure/config/airtableSGSST");
      const evt =
        eventos.find((e) => ((e.fields[c.eventosCapacitacionFields.ASISTENCIA_LINK] as string[]) || []).length > 0) ||
        eventos[0];
      return (await handler("../src/app/api/registros-asistencia/exportar/route", "POST"))(
        post("/api/registros-asistencia/exportar", { registroRecordId: evt?.id }, g)
      );
    },
  },
  {
    // Datos de la pantalla: no lee ni escribe en Airtable.
    nombre: "inspeccion-epp",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-epp/exportar/route", "POST"))(
        post(
          "/api/inspecciones-epp/exportar",
          {
            fechaInspeccion: new Date().toISOString().slice(0, 10),
            inspector: "Inspector de prueba",
            inspecciones: [
              { empleadoId: "x", idEmpleado: "1", nombreCompleto: "Trabajador Uno", condiciones: { casco: "B", guantes: "M", botas_seguridad: "R", otros: "NA" }, observaciones: "" },
              { empleadoId: "y", idEmpleado: "2", nombreCompleto: "Trabajador Dos", condiciones: { casco: "B" }, observaciones: "Cambiar guantes" },
            ],
          },
          g
        )
      ),
  },
  {
    nombre: "inspeccion-epp-consolidado",
    generar: async (g) =>
      (await handler("../src/app/api/inspecciones-epp/exportar/route", "GET"))(
        get("/api/inspecciones-epp/exportar", g)
      ),
  },
  // GET /api/inspecciones-epp/exportar/[id] no va aquí: sube a S3 y escribe en Airtable.
  {
    nombre: "equipos-excel",
    generar: async (g) => {
      const [insp] = await recientes((c) => c.inspEquiposTableId, (c) => c.inspEquiposFields.FECHA);
      const { airtableSGSSTConfig: c } = await import("../src/infrastructure/config/airtableSGSST");
      return (await handler("../src/app/api/inspecciones-equipos/exportar/route", "POST"))(
        post("/api/inspecciones-equipos/exportar", { idInspeccion: insp?.fields[c.inspEquiposFields.ID] }, g)
      );
    },
  },
  {
    nombre: "areas-excel",
    generar: async (g) => {
      const [insp] = await recientes((c) => c.inspeccionesAreasTableId, (c) => c.inspeccionesAreasFields.FECHA);
      const { airtableSGSSTConfig: c } = await import("../src/infrastructure/config/airtableSGSST");
      return (await handler("../src/app/api/inspecciones-areas/exportar/route", "POST"))(
        post("/api/inspecciones-areas/exportar", { idInspeccion: insp?.fields[c.inspeccionesAreasFields.ID] }, g)
      );
    },
  },

  // ── Evaluaciones ───────────────────────────────────────
  // Evento con evaluaciones respondidas. Se puede cambiar con MUESTRA_EVENTO_EVAL.
  {
    nombre: "informe-evaluaciones",
    generar: async (g) =>
      (await handler("../src/app/api/registros-asistencia/evaluaciones-pdf/route", "POST"))(
        post("/api/registros-asistencia/evaluaciones-pdf", { registroRecordId: EVENTO_EVAL }, g)
      ),
  },
  {
    nombre: "resultados-evaluacion",
    generar: async (g) =>
      (await handler("../src/app/api/evaluaciones/resultado-pdf-unificado/route", "POST"))(
        post("/api/evaluaciones/resultado-pdf-unificado", { registroRecordId: EVENTO_EVAL }, g)
      ),
  },
  // Inducciones (FT-SST-025) no tiene ruta que devuelva el PDF: se sube a S3.

  // ── Actas de entrega ───────────────────────────────────
  {
    nombre: "entregas-epp-pdf",
    generar: async (g) =>
      (await handler("../src/app/api/entregas-epp/exportar-pdf/route", "GET"))(
        get(`/api/entregas-epp/exportar-pdf?tipo=epp&mes=${mesActual}`, g)
      ),
  },
  {
    nombre: "entregas-epp-excel",
    generar: async (g) =>
      (await handler("../src/app/api/entregas-epp/exportar/route", "GET"))(
        get(`/api/entregas-epp/exportar?tipo=epp&mes=${mesActual}`, g)
      ),
  },
];

async function main() {
  const { generateJWT } = await import("../src/lib/jwt");
  const galleta = generateJWT({
    idEmpleado: "SCRIPT",
    nombreCompleto: "Script de prueba",
    correoElectronico: "script@sirius.local",
    numeroDocumento: "0",
    tipoPersonal: "Interno",
    ordenNivel: 1,
  });

  const pedidas = process.argv.slice(2);
  const elegidas = pedidas.length
    ? MUESTRAS.filter((m) => pedidas.includes(m.nombre))
    : MUESTRAS;
  if (elegidas.length === 0) {
    console.error(`Ninguna muestra se llama así. Disponibles: ${MUESTRAS.map((m) => m.nombre).join(", ")}`);
    process.exit(1);
  }

  fs.mkdirSync(SALIDA, { recursive: true });
  let fallos = 0;

  for (const m of elegidas) {
    const inicio = Date.now();
    try {
      const res = await m.generar(galleta);
      // 400/404: la base no tiene registros para esa muestra (p. ej. ninguna
      // inspección de camilla todavía). No es un fallo del formato.
      if (res && (res.status === 400 || res.status === 404)) {
        const cuerpo = await res.json().catch(() => null);
        console.log(`– ${m.nombre.padEnd(22)} sin datos: ${cuerpo?.message ?? res.status}`);
        continue;
      }
      if (!res || !res.ok) {
        fallos++;
        const detalle = res ? `${res.status} ${await res.text().catch(() => "")}` : "sin respuesta";
        console.error(`✖ ${m.nombre}: ${detalle.slice(0, 300)}`);
        continue;
      }
      const cabecera = res.headers.get("Content-Disposition") || "";
      const nombre = /filename="?([^";]+)"?/.exec(cabecera)?.[1] || `${m.nombre}.bin`;
      const buffer = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(path.join(SALIDA, nombre), buffer);
      const s = ((Date.now() - inicio) / 1000).toFixed(1);
      console.log(`✔ ${m.nombre.padEnd(22)} ${nombre}  (${(buffer.length / 1024).toFixed(0)} KB, ${s} s)`);
    } catch (err) {
      fallos++;
      console.error(`✖ ${m.nombre}:`, err);
    }
  }

  console.log(`\nSalida: ${SALIDA}`);
  if (fallos) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
