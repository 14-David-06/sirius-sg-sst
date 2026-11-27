// ══════════════════════════════════════════════════════════
// Datos corporativos de la empresa (variables EMPRESA_*)
//
// Hasta noviembre de 2026 este módulo dibujaba el encabezado y el pie
// corporativos de los PDF (razón social, NIT y datos de contacto). El
// PRC-SST-001 v02 reemplazó ese diseño por el membrete de la plantilla V02,
// que no lleva razón social ni NIT: ahora vive en `@/lib/documentos/pdf`.
//
// Aquí quedan:
//   - los datos de la empresa y su validación en tiempo de ejecución
//     (`datosEmpresa`), que prueba `scripts/test-validacion-empresa.ts`.
//     Ningún PDF la exige ya: el informe mensual toma la razón social de
//     `informes/organizacion.ts` y cae a la razón social completa si falta;
//   - `textoSeguroPdf`/`saneaFilas`, ahora delegados en `textoPdf`.
//
// `npm run check:env` valida las mismas variables por su cuenta
// (`src/infrastructure/config/validateConfig.ts`).
// ══════════════════════════════════════════════════════════
import { textoPdf } from "@/lib/documentos/pdf";

// ── Datos de la empresa (configurables vía env) ──────────
// Se leen de process.env en el módulo para no fallar en build-time; la
// validación se hace al usarlos (`validarVariablesEmpresa` / `datosEmpresa`).
const _EMPRESA = process.env.EMPRESA_NOMBRE;
const _RAZON_SOCIAL = process.env.EMPRESA_RAZON_SOCIAL;
const _NIT = process.env.EMPRESA_NIT;
const _TELEFONO = process.env.EMPRESA_TELEFONO;
const _CORREO = process.env.EMPRESA_CORREO;
const _DIRECCION = process.env.EMPRESA_DIRECCION;

/**
 * Lanza un error claro si falta alguna variable EMPRESA_*.
 * Para un generador que necesite imprimir NIT, teléfono o dirección.
 */
export function validarVariablesEmpresa(): void {
  const faltantes: string[] = [];
  if (!_EMPRESA) faltantes.push("EMPRESA_NOMBRE");
  if (!_RAZON_SOCIAL) faltantes.push("EMPRESA_RAZON_SOCIAL");
  if (!_NIT) faltantes.push("EMPRESA_NIT");
  if (!_TELEFONO) faltantes.push("EMPRESA_TELEFONO");
  if (!_CORREO) faltantes.push("EMPRESA_CORREO");
  if (!_DIRECCION) faltantes.push("EMPRESA_DIRECCION");

  if (faltantes.length > 0) {
    throw new Error(
      `Variables de entorno requeridas no definidas: ${faltantes.join(", ")}\n` +
        `Configura los datos de la empresa en .env.local y verifica con: npm run check:env`
    );
  }
}

/** Datos de la empresa ya validados. Lanza si falta alguna variable. */
export function datosEmpresa() {
  validarVariablesEmpresa();
  return {
    nombre: _EMPRESA!,
    razonSocial: _RAZON_SOCIAL!,
    nit: _NIT!,
    telefono: _TELEFONO!,
    correo: _CORREO!,
    direccion: _DIRECCION!,
  };
}

// Constantes sin validar, para quien solo necesita el valor si existe
// (p. ej. un valor por defecto que luego se sobrescribe).
export const EMPRESA = _EMPRESA!;
export const RAZON_SOCIAL = _RAZON_SOCIAL!;
export const NIT = _NIT!;
export const TELEFONO = _TELEFONO!;
export const CORREO = _CORREO!;
export const PLANTACION = _DIRECCION!;

// ── Texto para fuentes estándar de jsPDF ─────────────────

/** @deprecated Usar `textoPdf` de `@/lib/documentos/pdf`. */
export function textoSeguroPdf(valor: string): string {
  return textoPdf(valor);
}

/** Aplica `textoPdf` a todas las celdas de una tabla. */
export function saneaFilas(filas: string[][]): string[][] {
  return filas.map((fila) => fila.map((celda) => textoPdf(celda)));
}
