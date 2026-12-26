# Excel de existencias

En Inventario → Existencias hay dos acciones, disponibles con el permiso
`inventory.reports.read`:

- **Excel general:** ignora los filtros de pantalla y reúne todas las ubicaciones
  autorizadas para la sesión.
- **Excel con filtros:** aplica ubicación, búsqueda, tipo, estado físico,
  valoración, actividad y revisión de saldos. Sin ubicación seleccionada reúne
  todas las ubicaciones autorizadas. Incluye todos los resultados, sin paginación.

Cada archivo contiene Resumen (fecha, moneda, alcance y filtros), Existencias
(consolidado por artículo) y Por ubicación (saldos reales por ubicación). Una
ubicación seleccionada incluye únicamente artículos con saldo registrado allí.
Los saldos de cero también se incluyen si cumplen los filtros.

Los costos no determinados quedan vacíos; el resumen distingue valor conocido
de valoración completa. Las cantidades conservan la unidad base de cada artículo
y no se suman unidades incompatibles. Valores con más de 15 dígitos se escriben
como texto para evitar que Excel pierda precisión.

API: `GET /api/inventory-reports/stock/export?mode=all|filtered`. En modo filtrado
acepta `locationId`, `search`, `type`, `physical`, `valuation`, `activity` y
`attention`. La autorización y el alcance por negocio y ubicación se validan en
el servidor; la exportación no modifica inventario ni movimientos.

Validación: `node --test tests/inventory-stock-export.integration.test.cjs` y,
en la interfaz, `vitest run tests/inventory-stock-export.test.tsx`.
