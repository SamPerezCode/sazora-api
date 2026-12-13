# Prompt para Lovable / frontend

Integra ventas por producto y categoría en la pantalla existente **Dashboard e
informes → Ventas** de Sazora. Conserva su estilo, navegación y componentes. No
necesitamos otra pantalla general ni rediseñar el dashboard. Añade filtros,
una tabla de productos y un detalle reutilizando los patrones actuales.

El backend ya está implementado. Fuente del contrato completo:
`docs/sales-product-report-contract.md`. No inventes endpoints, campos ni cálculos
financieros en el navegador. Despliegue del backend es requisito para integrar.

## 1. Filtros

Conservar Desde/Hasta, sede, modalidad, canal y empleado. Añadir:

- **Categoría**, con “Todas las categorías”.
- **Producto**, buscable, con “Todos los productos”. Debe poder usarse sin elegir
  categoría. Con categoría seleccionada, mostrar sus productos históricos.
- Orden del ranking/tabla: **Más unidades vendidas** / **Mayor importe vendido**.

Fuente: `data.analysis.filterOptions.categories` y `.products`. Incluye productos
vendidos aunque hoy estén inactivos o hayan cambiado de categoría. Se obtiene en
la misma consulta del reporte, no requiere permiso de administrar productos.
Son opciones con ventas en las fechas/alcance consultados, no todo el catálogo.
Los productos pueden aparecer en varias categorías históricas: deduplicar por ID
en el selector global y usar clave productId+categoryId en las filas de tabla.

Al cambiar categoría, limpiar el producto si pertenece a otra categoría. Mantener
estado de filtros editados separado del aplicado. Aplicar reinicia las tres
paginaciones. Limpiar restaura las opciones por defecto y respeta sede autorizada.
No mandar "ALL", cero ni cadena vacía: omitir query params no seleccionados.

## 2. API existente ampliada

Autenticación normal del usuario, permiso `sales.reports.read`:

```http
GET /api/sales-reports/history?from=2026-12-01&to=2026-12-13&locationId=1&categoryId=2&productSort=QUANTITY
GET /api/sales-reports/history?from=2026-12-01&to=2026-12-13&productId=11
GET /api/sales-reports/history/export?from=2026-12-01&to=2026-12-13&locationId=1&categoryId=2
```

Parámetros: from/to obligatorios YYYY-MM-DD; locationId, categoryId, productId,
serviceType, sourceChannel, openedByMembershipId opcionales.
productSort=QUANTITY|AMOUNT (por defecto QUANTITY).

Paginación independiente:

- productPage/productPageSize: tabla de productos; defecto 1/20.
- detailPage/detailPageSize: líneas del detalle; defecto 1/20.
- page/pageSize: historial de ventas/pedidos; defecto 1/20.
- Tamaños máximos 100; topLimit limita solo el ranking, defecto 10, máximo 50.

Respuesta habitual `{status:"success",data:report}`. Nuevos datos en
`data.analysis`: summary, products.rows/pagination, detail.rows/pagination,
filterOptions, filters y bases de fecha/categoría/devoluciones. Consulta el
documento de contrato para todas las propiedades y tipos exactos.

## 3. Indicadores y títulos

**Ahora todo el informe usa fecha de venta**, no cierre de la orden. El backend
devuelve financialSource=SALES y analysis.dateBasis=SOLD_AT. Cambiar los títulos
“Importe de órdenes cerradas”, “Órdenes cerradas” y similares por “Importe vendido”,
“Ventas”, “Unidades vendidas” y “Promedio por venta”. El historial se llama
“Historial de ventas”; usar history.sales[].soldAt como fecha principal.
Mantener orderId y acceso al detalle completo de la orden.

Todas las tarjetas, gráficos, ranking, sedes y tablas deben actualizarse con los
mismos filtros aplicados. No dejar rentabilidad global cuando el usuario filtró
un producto. Los campos existentes summary/profitability/byServiceType/
bySourceChannel/byLocation/topProducts/history ya vienen filtrados del backend.

Con selección parcial, “Promedio por venta” debe aclarar que corresponde a los
productos seleccionados, no al total de la cuenta. Mostrar chips de categoría y
producto aplicados y una nota breve: “Solo se incluyen los productos filtrados”.

Resumen adicional usando analysis.summary:

- quantitySold: unidades vendidas.
- quantityRefunded: unidades devueltas.
- netQuantity: unidades netas.
- salesTotal: vendido con impuestos antes de devoluciones.
- refundedTotal: devuelto con impuestos.
- effectiveTotal: venta efectiva con impuestos.

Conservar tarjetas de rentabilidad sin impuestos desde profitability. Los null
son “Sin datos de costo”, no $0. No llamar utilidad neta a grossProfit; es bruta.
Formatear dinero con moneda del negocio y normalmente dos decimales; conservar
precisión de la API para datos, sin recalcular resultados desde valores visibles.

Texto de ayuda: “Periodo según fecha de venta. Las devoluciones incluyen todas
las registradas de esas ventas. Los importes de productos no incluyen propinas”.
Categoría corresponde a la categoría guardada al vender, no a la actual.

## 4. Tabla “Ventas por producto”

Insertar debajo del resumen/ranking y antes del historial, usando
analysis.products.rows y su propia paginación. Columnas principales:

Producto · Categoría · Vendidas · Devueltas · Netas · Importe vendido · Devuelto ·
Venta efectiva · Ventas · Ver detalle.

Mapeo: productName, categoryName, quantitySold, quantityRefunded, netQuantity,
salesTotal, refundedTotal, effectiveTotal, orderCount. Mostrar descuentos,
impuestos, neto y costo/utilidad/margen en expansión o columnas opcionales, según
espacio. No llenar la pantalla de tarjetas para cada propiedad.

Ordenar a través de productSort en la API, no solo las filas de la página actual.
El ranking usa el mismo criterio. Identificar explícitamente “por unidades” o
“por importe”. orderCount no se suma entre productos: una venta puede repetirse
en varias filas. Totales vienen de analysis.summary, no de la página visible.

## 5. Ver detalle

Desde un producto abrir panel/modal reutilizando el patrón de detalle actual.
Consultar /history con los mismos filtros aplicados + productId de la fila y
categoryId histórico de esa fila cuando no sea null; detailPage=1.
Si categoryId es null y el producto tuvo otras categorías, el backend no admite
filtro “solo sin categoría”: mostrar el detalle completo del producto sin fingir
un aislamiento que la API no ofrece, y explicar el alcance.

Mostrar analysis.detail.rows: fecha soldAt en zona del negocio, pedido orderId,
sede locationName, modalidad serviceType, canal sourceChannel, cantidades,
importes, descuentos, impuestos, devoluciones y venta efectiva. Clave saleItemId.
Desde cada línea conservar acceso al detalle de su pedido sin cambiar el filtro
del informe principal. Este detalle tiene su propia carga/error/paginación.

## 6. Descargar Excel

Reutilizar el botón **Descargar Excel**. Mandar exactamente los filtros APLICADOS
a `/api/sales-reports/history/export`, incluidos categoría, producto y productSort.
Descargar como blob y respetar Content-Disposition (fallback nombre .xlsx).
Revocar object URLs al terminar. No generar Excel desde la tabla en memoria.

El servidor incluye todas las filas, no solo la página o topLimit, y genera:
Resumen · Por producto · Detalle. Si el usuario cambia filtros sin aplicarlos,
la descarga sigue correspondiendo a los resultados aplicados que ve.

Mostrar estado “Preparando Excel”, bloquear doble clic y permitir recuperación
si falla. Un error JSON debe leerse aunque la respuesta se esperaba como blob.
422 SALES_EXPORT_LIMIT_EXCEEDED: pedir reducir fechas o aplicar más filtros,
sin descargar JSON con nombre .xlsx. 401/403: manejo de sesión/permisos existente.

## 7. Estados y diseño adaptable

Diseñar escritorio y móvil conservando la UI actual. En móvil los nuevos filtros
se apilan; tabla con tarjetas/expansión o desplazamiento horizontal controlado.
Mantener visible categoría/producto aplicados. Estados: carga inicial, aplicación
de filtros, vacío, error recuperable, costos incompletos, exportando y límite
excedido. Evitar respuestas antiguas que sobrescriban filtros nuevos mediante
cancelación de solicitudes o identificador de petición.

No modificar pedidos, registrar pagos, imprimir ni crear trabajos de impresión
desde estas consultas o desde Descargar Excel. No tocar otras pestañas del dashboard.

## 8. Validación de integración

Comprobar: sin filtros; categoría; producto sin categoría; producto+categoría;
combinación sin ventas; cuenta con productos de varias categorías; devoluciones;
producto inactivo histórico; costos null; varias páginas; permisos por sede;
descarga con todos los resultados; criterios de ranking; detalle del pedido;
fechas de venta distintas al cierre; desktop y móvil. No usar datos ficticios
como resultados de producción. No implementar nuevas rutas por suposición.
