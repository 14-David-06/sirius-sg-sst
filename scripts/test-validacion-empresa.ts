/**
 * Script de prueba para verificar que la validación de variables de empresa
 * funcione correctamente en runtime (no en build-time).
 *
 * Uso:
 *   npx tsx scripts/test-validacion-empresa.ts
 */

// Simular que las variables no están definidas
delete process.env.EMPRESA_NOMBRE;
delete process.env.EMPRESA_RAZON_SOCIAL;
delete process.env.EMPRESA_NIT;
delete process.env.EMPRESA_TELEFONO;
delete process.env.EMPRESA_CORREO;
delete process.env.EMPRESA_DIRECCION;

async function testValidacion() {
  console.log("Probando validación de variables de empresa...\n");

  try {
    // Importar dinámicamente después de limpiar las variables.
    // El membrete de la plantilla V02 (PRC-SST-001) ya no imprime datos de la
    // empresa; la validación quedó en `datosEmpresa()`, que usa el informe
    // mensual antes de generar el PDF.
    const { datosEmpresa } = await import("../src/lib/pdf/corporativo");

    // Intentar leer los datos (debería fallar)
    datosEmpresa();

    console.log("❌ Error: datosEmpresa() no lanzó error cuando debería");
    console.log("   Las variables están ausentes pero la función no validó.");
    console.log("❌ FALLO: La función se ejecutó sin las variables requeridas");
    process.exit(1);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message.includes("Variables de entorno requeridas no definidas")) {
        console.log("✅ ÉXITO: La validación funcionó correctamente");
        console.log("\nError esperado capturado:");
        console.log(error.message);
        process.exit(0);
      } else {
        console.log("❌ Error inesperado:");
        console.log(error.message);
        process.exit(1);
      }
    }
  }
}

testValidacion().catch((error) => {
  console.error("Error ejecutando la prueba:", error);
  process.exit(1);
});
