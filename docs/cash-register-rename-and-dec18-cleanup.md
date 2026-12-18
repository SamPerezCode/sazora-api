# Edición del nombre de caja y mantenimiento del 18 de diciembre de 2026

## Edición de nombre

`PATCH /api/cash-registers/:cashRegisterId`

Autenticación de usuario y permiso `locations.manage`, igual que al crear cajas.
Se valida el negocio de la sesión y el acceso a la sede de la caja. No admite
credenciales del agente de impresión.

```json
{ "name": "Caja principal Castellana" }
```

Nombre obligatorio, recortado, de 1 a 120 caracteres. El cuerpo es estricto:
código, sede, estado y cualquier campo adicional son rechazados. No se crea otra
caja ni se modifica el turno, sus importes, sus pagos o su identificador.
Se permite renombrar una caja con turno abierto. Repetir el mismo nombre no crea
operaciones financieras.

Respuesta 200 con `{ "status": "success", "data": { "cashRegister": ... } }`.
El objeto conserva el contrato usado por POST y GET de cajas: `id`, `businessId`,
`locationId`, `code`, `name`, `isActive`, `createdAt`, `updatedAt` y `location`.

Errores: 400 por validación; 401 sin sesión; 403 `FORBIDDEN` sin permiso;
403 `LOCATION_ACCESS_DENIED` sin acceso a la sede; 404 `CASH_REGISTER_NOT_FOUND`
si la caja no existe en el negocio autenticado. Se conserva también la validación
existente `LOCATION_NOT_SALES_ENABLED` para usuarios con acceso por sede.

Frontend: botón «Editar nombre» en cada caja, visible con `locations.manage`.
Abre un modal del diseño actual con el nombre precargado, Guardar y Cancelar.
Al guardar se envía únicamente el nombre y se recarga el listado. La edición
rechaza respuestas de otro negocio o identificador. No imprime documentos.

No requiere migraciones. Requiere publicar backend y frontend para usar la opción.

## Limpieza puntual completada en producción

Previa copia completa, restauración y ensayo en un MySQL aislado:

- Eliminados siete usuarios de prueba y sus asignaciones de roles/sedes.
- Se conservó sin cambios `samyr.perezpabon@gmail.com`, con su rol ADMIN activo.
- Eliminadas las órdenes 50 y 51, la venta 39 y sus documentos/pagos/comandas.
- Eliminadas la mesa 1, la caja 1 y su turno de prueba 4 con sus dependencias.
- Se conservaron exactamente el catálogo actual, inventario, impuestos, sedes,
  organización, áreas y configuración de impresión.
- Se verificaron todas las claves foráneas antes y después de confirmar la
  transacción. No hubo movimientos ni saldos de inventario que revertir.
- El backend fue pausado durante el mantenimiento y reactivado al terminar.

Respaldo privado: `backups/cleanup-20261218/sazora_db-before-cleanup.sql`.
SHA-256: `f91cd5cf935964e37823b3aeda4363bbba50c559a6122b73d3f1a29194ac26c9`.
El manifiesto y el resultado están en la misma carpeta, excluida de Git.
El script de limpieza es una operación única con comprobaciones de identidad,
registros esperados y estado del respaldo; no es una migración ni se ejecuta al
desplegar. No debe repetirse después de ingresar nuevas operaciones.

Validación de la edición: seis pruebas HTTP/MySQL aisladas y tres pruebas del
cliente de frontend, además de compilación y lint en ambos repositorios.
