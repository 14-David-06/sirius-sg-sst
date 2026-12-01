/**
 * Habilita evaluaciones interactivas (capacitaciones en HTML) en un evento.
 *
 * Por cada código de plantilla declarado en src/lib/evaluaciones/interactivas.ts:
 *   1. Lee el quiz final (`const QZ = [...]`) del HTML en public/
 *   2. Crea sus preguntas en el Banco de Preguntas (copia exacta del HTML)
 *   3. Crea la plantilla y la vincula a las programaciones del evento
 * Si la plantilla ya existe, solo completa lo que falte (es idempotente).
 *
 * Solo se pueden evaluar eventos vinculados a una programación del plan. Si el
 * evento no tiene ninguna, `--programacion=recXXX` lo vincula —a él y a sus
 * asistentes— igual que lo hace el registro de asistencia, y marca esa
 * programación como ejecutada.
 *
 * Uso:
 *   npm run evaluacion:interactiva -- <eventoRecordId> <codigoPlantilla…> [--programacion=recXXX] [--dry-run]
 *
 * Ejemplo:
 *   npm run evaluacion:interactiva -- recsqIvHbXUtiR2rv PLNT-NOV-2026-VIAL PLNT-NOV-2026-5S --programacion=recFzbAWfwBzZJizb
 */

import "./_load-env";
import { readFileSync } from "fs";
import { join } from "path";
import vm from "vm";
import { airtableSGSSTConfig, getSGSSTUrl, getSGSSTHeaders } from "../src/infrastructure/config/airtableSGSST";
import {
  evaluacionInteractivaPorCodigo,
  type DefinicionEvaluacionInteractiva,
} from "../src/lib/evaluaciones/interactivas";

const PUNTAJE_MINIMO = 60; // coincide con el corte del HTML: desde 5 de 8 (62 %) ya no es «En entrenamiento»
const INTENTOS = 3;
const PUNTOS_POR_PREGUNTA = 1;
const LETRAS = ["A", "B", "C", "D", "E", "F"];

interface PreguntaQuiz {
  q: string;
  opts: string[];
  ok: number;
  exp: string;
}

type Registro = { id: string; fields: Record<string, unknown> };

const c = airtableSGSSTConfig;
const headers = getSGSSTHeaders();
let dryRun = false;

// ── Airtable ─────────────────────────────────────────────────────────

async function leer(tabla: string, params: string): Promise<Registro[]> {
  const todos: Registro[] = [];
  let offset = "";
  do {
    const url = `${getSGSSTUrl(tabla)}?returnFieldsByFieldId=true&${params}${offset ? `&offset=${offset}` : ""}`;
    const res = await fetch(url, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`Lectura ${tabla}: ${res.status} ${await res.text()}`);
    const data = await res.json();
    todos.push(...data.records);
    offset = data.offset || "";
  } while (offset);
  return todos;
}

async function leerUno(tabla: string, id: string): Promise<Registro> {
  const res = await fetch(`${getSGSSTUrl(tabla)}/${id}?returnFieldsByFieldId=true`, { headers, cache: "no-store" });
  if (!res.ok) throw new Error(`Lectura ${tabla}/${id}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function crear(tabla: string, registros: Record<string, unknown>[]): Promise<Registro[]> {
  if (dryRun) return registros.map((fields, i) => ({ id: `recDRYRUN${i}`, fields }));
  const creados: Registro[] = [];
  for (let i = 0; i < registros.length; i += 10) {
    const lote = registros.slice(i, i + 10).map((fields) => ({ fields }));
    const res = await fetch(`${getSGSSTUrl(tabla)}?returnFieldsByFieldId=true`, {
      method: "POST",
      headers,
      body: JSON.stringify({ records: lote }),
    });
    if (!res.ok) throw new Error(`Creación en ${tabla}: ${res.status} ${await res.text()}`);
    creados.push(...(await res.json()).records);
  }
  return creados;
}

async function actualizar(tabla: string, cambios: { id: string; fields: Record<string, unknown> }[]) {
  if (dryRun || cambios.length === 0) return;
  for (let i = 0; i < cambios.length; i += 10) {
    const res = await fetch(getSGSSTUrl(tabla), {
      method: "PATCH",
      headers,
      body: JSON.stringify({ records: cambios.slice(i, i + 10) }),
    });
    if (!res.ok) throw new Error(`Actualización en ${tabla}: ${res.status} ${await res.text()}`);
  }
}

const escapar = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

// ── Quiz del HTML ────────────────────────────────────────────────────

function extraerQuiz(def: DefinicionEvaluacionInteractiva): PreguntaQuiz[] {
  const ruta = join(process.cwd(), "public", def.archivo);
  const html = readFileSync(ruta, "utf8");
  const m = html.match(/const\s+QZ\s*=\s*(\[[\s\S]*?\n\s*\]);/);
  if (!m) throw new Error(`${def.archivo}: no se encontró el arreglo QZ del quiz final.`);
  // Solo se evalúa el literal del arreglo, en un contexto vacío y con tiempo límite.
  const crudo = vm.runInNewContext(`(${m[1]})`, Object.create(null), { timeout: 1000 });
  const quiz = JSON.parse(JSON.stringify(crudo)) as PreguntaQuiz[];
  if (!Array.isArray(quiz) || quiz.length === 0) throw new Error(`${def.archivo}: QZ vacío.`);
  quiz.forEach((p, i) => {
    const valida =
      typeof p.q === "string" && p.q.trim() &&
      Array.isArray(p.opts) && p.opts.length >= 2 && p.opts.length <= LETRAS.length &&
      p.opts.every((o) => typeof o === "string" && o.trim()) &&
      Number.isInteger(p.ok) && p.ok >= 0 && p.ok < p.opts.length;
    if (!valida) throw new Error(`${def.archivo}: la pregunta ${i + 1} del quiz no tiene la forma {q, opts, ok, exp}.`);
  });
  return quiz;
}

// ── Plantilla ────────────────────────────────────────────────────────

async function asegurarPlantilla(
  def: DefinicionEvaluacionInteractiva,
  progIds: string[],
  vigencia: string
): Promise<void> {
  const pF = c.plantillasEvalFields;
  const bF = c.bancoPreguntasFields;
  const ppF = c.pregXPlantFields;
  const quiz = extraerQuiz(def);
  console.log(`\n── ${def.codigo} · ${def.nombre}`);
  console.log(`   HTML: public${def.archivo} · quiz de ${quiz.length} preguntas`);

  const existentes = await leer(
    c.plantillasEvalTableId,
    `filterByFormula=${encodeURIComponent(`{${pF.CODIGO}}="${escapar(def.codigo)}"`)}`
  );
  if (existentes.length > 1) throw new Error(`Hay ${existentes.length} plantillas con el código ${def.codigo}.`);
  let plantilla = existentes[0];

  if (plantilla) {
    const progsActuales = (plantilla.fields[pF.PROGRAMACIONES] as string[]) || [];
    const faltan = progIds.filter((p) => !progsActuales.includes(p));
    const cambios: Record<string, unknown> = {};
    if (faltan.length) cambios[pF.PROGRAMACIONES] = [...progsActuales, ...faltan];
    if (plantilla.fields[pF.ESTADO] !== "Activa") cambios[pF.ESTADO] = "Activa";
    if (Object.keys(cambios).length) {
      await actualizar(c.plantillasEvalTableId, [{ id: plantilla.id, fields: cambios }]);
      console.log(`   Plantilla existente ${plantilla.id}: actualizada (${Object.keys(cambios).length} campo(s)).`);
    } else {
      console.log(`   Plantilla existente ${plantilla.id}: ya estaba activa y vinculada.`);
    }
    const nPreg = ((plantilla.fields[pF.PREGUNTAS_LINK] as string[]) || []).length;
    if (nPreg > 0) {
      if (nPreg !== quiz.length) console.warn(`   ⚠️  Tiene ${nPreg} preguntas y el quiz del HTML ${quiz.length}. Revísala.`);
      return;
    }
  } else {
    const [creada] = await crear(c.plantillasEvalTableId, [
      {
        [pF.CODIGO]: def.codigo,
        [pF.NOMBRE]: def.nombre,
        [pF.DESCRIPCION]: def.descripcion,
        [pF.TIPO]: "Conocimientos",
        [pF.PUNTAJE_MINIMO]: PUNTAJE_MINIMO,
        [pF.TIEMPO_LIMITE]: 0,
        [pF.INTENTOS]: INTENTOS,
        [pF.ALEATORIZAR]: false,
        [pF.MOSTRAR_RETRO]: true,
        [pF.ESTADO]: "Activa",
        [pF.VIGENCIA]: vigencia,
        [pF.POBLACION]: "Todos los Colaboradores",
        [pF.CATEGORIAS]: ["CAT-1 Seguridad"],
        [pF.PROGRAMACIONES]: progIds,
      },
    ]);
    plantilla = creada;
    console.log(`   Plantilla creada: ${plantilla.id} (mínimo ${PUNTAJE_MINIMO} %, ${INTENTOS} intentos)`);
  }

  // Preguntas del banco: se reusan las que ya existan con el mismo código
  const codigoPregunta = (i: number) => `${def.prefijoPreguntas}-${String(i + 1).padStart(3, "0")}`;
  const previas = await leer(
    c.bancoPreguntasTableId,
    `filterByFormula=${encodeURIComponent(`FIND("${escapar(def.prefijoPreguntas)}-", {${bF.CODIGO}}) > 0`)}`
  );
  const porCodigo = new Map(previas.map((r) => [r.fields[bF.CODIGO] as string, r.id]));
  const nuevas = quiz
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => !porCodigo.has(codigoPregunta(i)));
  const creadas = await crear(
    c.bancoPreguntasTableId,
    nuevas.map(({ p, i }) => ({
      [bF.CODIGO]: codigoPregunta(i),
      [bF.TEXTO]: p.q,
      [bF.TIPO]: "Selección Única",
      [bF.OPCIONES_JSON]: JSON.stringify(
        p.opts.map((texto, k) => ({ key: LETRAS[k], texto, correcta: k === p.ok }))
      ),
      [bF.RESPUESTA_CORRECTA]: LETRAS[p.ok],
      [bF.CATEGORIA]: def.categoriaBanco,
      [bF.DIFICULTAD]: "Básica",
      [bF.ESTADO]: "Activa",
      [bF.PUNTAJE_BASE]: PUNTOS_POR_PREGUNTA,
      [bF.EXPLICACION]: p.exp || "",
    }))
  );
  nuevas.forEach(({ i }, k) => porCodigo.set(codigoPregunta(i), creadas[k].id));
  console.log(`   Banco de preguntas: ${creadas.length} creadas, ${quiz.length - creadas.length} reutilizadas`);

  const prefijoCfg = def.codigo.replace(/^PLNT-/, "CFG-");
  await crear(
    c.pregXPlantTableId,
    quiz.map((_, i) => ({
      [ppF.CODIGO]: `${prefijoCfg}-${String(i + 1).padStart(2, "0")}`,
      [ppF.PLANTILLA]: [plantilla.id],
      [ppF.PREGUNTA]: [porCodigo.get(codigoPregunta(i))!],
      [ppF.ORDEN]: i + 1,
      [ppF.PUNTAJE]: PUNTOS_POR_PREGUNTA,
      [ppF.OBLIGATORIA]: true,
    }))
  );
  console.log(`   Preguntas por plantilla: ${quiz.length} vinculadas (${PUNTOS_POR_PREGUNTA} punto c/u)`);
}

// ── Evento ───────────────────────────────────────────────────────────

async function vincularEvento(evento: Registro, progId: string): Promise<void> {
  const evtF = c.eventosCapacitacionFields;
  const aF = c.asistenciaCapacitacionesFields;
  const pgF = c.programacionCapacitacionesFields;

  const prog = await leerUno(c.programacionCapacitacionesTableId, progId);
  console.log(`\n🔗 Vinculando el evento a ${prog.fields[pgF.IDENTIFICADOR]} (${prog.fields[pgF.MES]})`);

  const asisIds = (evento.fields[evtF.ASISTENCIA_LINK] as string[]) || [];
  const asistencias = asisIds.length
    ? await leer(
        c.asistenciaCapacitacionesTableId,
        `filterByFormula=${encodeURIComponent(`OR(${asisIds.map((id) => `RECORD_ID()="${id}"`).join(",")})`)}`
      )
    : [];
  const sinProg = asistencias.filter((r) => !((r.fields[aF.PROGRAMACION_LINK] as string[]) || []).length);

  await actualizar(c.eventosCapacitacionTableId, [{ id: evento.id, fields: { [evtF.PROGRAMACION_LINK]: [progId] } }]);
  await actualizar(
    c.asistenciaCapacitacionesTableId,
    sinProg.map((r) => ({ id: r.id, fields: { [aF.PROGRAMACION_LINK]: [progId] } }))
  );
  await actualizar(c.programacionCapacitacionesTableId, [
    {
      id: progId,
      fields: {
        [pgF.EJECUTADO]: true,
        [pgF.FECHA_EJECUCION]: evento.fields[evtF.FECHA],
        [pgF.TOTAL_ASISTENTES]: asistencias.length,
      },
    },
  ]);
  console.log(`   Evento vinculado · ${sinProg.length} de ${asistencias.length} asistentes vinculados`);
  console.log(`   Programación marcada como ejecutada el ${evento.fields[evtF.FECHA]} con ${asistencias.length} asistentes`);
}

// ── Main ─────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  dryRun = args.includes("--dry-run");
  const progArg = args.find((a) => a.startsWith("--programacion="))?.split("=")[1];
  const [eventoId, ...codigos] = args.filter((a) => !a.startsWith("--"));

  if (!eventoId || codigos.length === 0) {
    console.error(
      "\n❌ Uso: npm run evaluacion:interactiva -- <eventoRecordId> <codigoPlantilla…> [--programacion=recXXX] [--dry-run]"
    );
    process.exit(1);
  }
  const defs = codigos.map((cod) => {
    const def = evaluacionInteractivaPorCodigo(cod);
    if (!def) throw new Error(`${cod} no está declarado en src/lib/evaluaciones/interactivas.ts`);
    return def;
  });
  defs.forEach(extraerQuiz); // falla antes de escribir nada si un HTML no sirve

  if (dryRun) console.log("\n🧪 DRY RUN — no se escribe nada en Airtable");

  const evtF = c.eventosCapacitacionFields;
  const evento = await leerUno(c.eventosCapacitacionTableId, eventoId);
  const fecha = evento.fields[evtF.FECHA] as string;
  let progIds = (evento.fields[evtF.PROGRAMACION_LINK] as string[]) || [];
  console.log(`\n📋 Evento ${evento.fields[evtF.CODIGO]} · ${fecha} · ${evento.fields[evtF.ESTADO]}`);

  if (progIds.length === 0) {
    if (!progArg) {
      console.error(
        "\n❌ El evento no está vinculado a ninguna programación del plan y sin ella no puede tener evaluación.\n" +
          "   Indica cuál con --programacion=recXXX"
      );
      process.exit(1);
    }
  } else if (progArg && !progIds.includes(progArg)) {
    console.warn(`\n⚠️  El evento ya tiene programaciones (${progIds.join(", ")}); se ignora --programacion.`);
  }
  const vincular = progIds.length === 0 && !!progArg;
  if (vincular) progIds = [progArg!];

  const vigencia = (fecha || new Date().toISOString()).slice(0, 4);
  for (const def of defs) await asegurarPlantilla(def, progIds, vigencia);

  // Al final: los asistentes solo ven las evaluaciones cuando ya existen completas.
  if (vincular) await vincularEvento(evento, progArg!);

  console.log(`\n✅ ${dryRun ? "Simulación terminada" : "Evaluaciones interactivas habilitadas"}.`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("\n❌", e instanceof Error ? e.message : e);
    process.exit(1);
  });
