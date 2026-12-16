# Limpieza única de pruebas del negocio 1

Operación de mantenimiento autorizada para preparar el negocio para datos reales.
No es una migración y no debe ejecutarse al desplegar la aplicación.

## Ejecución verificada

Completada el 16 de diciembre de 2026 en producción, negocio 1. Se eliminaron
1.732 registros operativos de prueba, conservando sin cambios las 27 tablas de
configuración. Se verificaron las claves foráneas antes y después de COMMIT.
La API se reactivó y se comprobó su respuesta HTTPS con estado 200.

Respaldo completo: 1.744.536 bytes, 86 tablas; restauración y ensayo verificados.
SHA-256: `e60383ec65469aefde720cff7b324efb9ec9c0426b67daabc029eb50cd47057d`.

## Alcance

Se conserva la configuración completa de organización, datos fiscales, marca,
sedes, mesas, áreas, impuestos, métodos de pago, cajas, usuarios, empleados,
roles, permisos, agentes de impresión, impresoras, asignaciones y preferencias.
También se conserva el historial de migraciones. Los identificadores y las
secuencias no se reinician. No se elimina ningún archivo de uploads.

Se elimina el catálogo de prueba (productos, categorías, insumos, recetas y
equipos), las existencias y toda la actividad dependiente de ese catálogo:
producción, compras, transferencias, reservas, movimientos, clientes de prueba,
solicitudes públicas, pedidos, comandas, ventas, pagos, devoluciones, turnos y
movimientos de caja, documentos y trabajos/artefactos de impresión de prueba.
Los informes calculados quedan vacíos al retirar sus registros de origen.

## Salvaguardas

- Acceso explícito por túnel de producción en 127.0.0.1:13306. Nunca utiliza
  DB_HOST/DB_PORT de desarrollo para seleccionar el servidor de destino.
- Las credenciales se leen de .env sin mostrarlas ni escribirlas en el respaldo.
  El respaldo sí contiene datos privados de aplicación y hashes de autenticación;
  se guarda en backups/, excluida de Git. Debe mantenerse como archivo privado.
- El proceso comprueba que el servidor contiene únicamente el negocio 1 y
  rechaza cualquier tabla que no figure en las listas revisadas.
- Se pausa el backend antes de la copia. Los agentes no pueden reclamar nuevos
  trabajos durante la pausa. Se rechaza la limpieza si hay trabajos reservados
  o con envío físico autorizado.
- Copia SQL completa con esquema, datos binarios, disparadores, rutinas y eventos.
- Restauración en un MySQL temporal independiente del servidor y de desarrollo.
- Comparación de hashes de los datos de todas las tablas tras la restauración.
- Ensayo de limpieza en esa restauración antes de tocar los datos de producción.
- Limpieza transaccional del negocio 1. FOREIGN_KEY_CHECKS se desactiva únicamente
  en la conexión de mantenimiento para resolver dependencias circulares; antes
  de COMMIT se comprueban explícitamente todas las claves foráneas y se comparan
  los hashes de cada tabla conservada. Cualquier diferencia provoca ROLLBACK.
- Sin TRUNCATE, DROP, reinicio de AUTO_INCREMENT ni modificaciones de esquema.
- Se verifica nuevamente que el origen no cambió desde el respaldo antes de
  aplicar. El archivo reset-result.json evita repetir una ejecución registrada.

## Archivos privados de evidencia

En backups/business-1-before-real-data/:

- sazora_db-before-reset.sql: copia completa recuperable.
- snapshot.json: cantidad y hash de datos por tabla antes de la limpieza.
- manifest.json: SHA-256, tamaño y validaciones del respaldo y del ensayo.
- cleanup-review.sql: SQL para revisar; termina en ROLLBACK intencionadamente.
- reset-result.json: resultado de la ejecución y estado final por tabla.

Una copia con nombre incomplete-first-attempt.sql es parcial y NO sirve como
respaldo de recuperación. Solamente se considera válido el archivo del manifiesto
con restorationVerified y cleanupRehearsalVerified iguales a true.

## Recuperación

Si fuera necesario restaurar, pausar primero toda la aplicación y conservar una
copia del estado actual. Restaurar el SQL verificado inicialmente en otro MySQL
aislado para decidir qué datos recuperar. No importar directamente encima de una
base que ya contenga ventas reales: la copia incluye definiciones y datos de
tablas de configuración y operación anteriores a esta limpieza.

La limpieza del servidor no borra el historial ni la cola local del agente de
Windows, ni las intenciones de impresión almacenadas en navegadores. Deben
revisarse esos pendientes de prueba antes de operar con datos reales, sin
desemparejar el agente ni borrar su configuración de impresoras.
