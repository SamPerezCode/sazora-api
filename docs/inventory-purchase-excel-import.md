# Compras desde Excel

En Inventario → Compras, **Registrar compra desde Excel** descarga la plantilla,
permite seleccionar una ubicación autorizada, revisa el archivo y confirma una
sola compra de hasta 100 líneas. Usa artículos y presentaciones ya existentes.

La hoja `Compras` requiere SKU, nombre exacto de presentación, cantidad de
presentaciones, costo bruto **total de la línea**, descuento total, adicionales,
proveedor, documento del proveedor, referencia de compra, fecha ISO y notas.
Proveedor, documento, referencia y fecha deben coincidir en todas las filas.
Las hojas de instrucciones y ejemplos no se importan. No se admiten fórmulas en
las columnas de entrada. Se conservan los límites de 2 MB y descompresión del
importador de artículos.

Endpoints con autenticación y `inventory.purchases.create`:

- `GET /api/inventory-movements/purchases/import/template`
- `POST /api/inventory-movements/purchases/import/preview`: multipart `file`, `locationId`.
- `POST /api/inventory-movements/purchases/import`: los mismos campos más
  `expectedHash` del archivo revisado e `idempotencyKey` UUID.

El servidor valida empresa, ubicación asignada, catálogo activo, cantidades,
descuentos y precisión. Calcula contenido recibido, costo neto y costo base.
Revalida el catálogo al confirmar y registra cabecera, líneas, saldos y solicitud
en una sola transacción. Un reintento con la misma clave devuelve la compra
existente; otra carga con esa clave genera conflicto. No registra pagos en caja.
Una importación con otra clave es una nueva compra, igual que en el formulario
manual; revisar la referencia antes de confirmar.

Aplicar migraciones 090 y 091 antes del despliegue. La 091 permite conservar la
unidad histórica de líneas afectadas por una corrección excepcional; sus valores
originales no se convierten ni recalculan. No habilita cambios generales de unidad
desde el formulario. La corrección puntual de huevos y la consolidación de Vitina
se registraron con respaldo y ensayo previo mediante mantenimiento autorizado.
