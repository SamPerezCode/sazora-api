# Ventas por producto y categoría

Implementado en el backend. No requiere migración: usa los snapshots de `sales`,
`sale_items` y las devoluciones existentes. Requiere desplegar esta versión y
actualizar frontend. No modifica ventas, pagos, inventario ni documentos emitidos.

## Rutas y autorización

- `GET /api/sales-reports/history`: JSON `{status:"success",data:report}`.
- `GET /api/sales-reports/history/export`: archivo XLSX, attachment,
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- Ambas requieren sesión de usuario y permiso `sales.reports.read`.
- Conservan el control de negocio y de sedes. Un usuario sin alcance global debe
  usar una sede asignada (por defecto su sede predeterminada); otra sede devuelve
  `403 LOCATION_ACCESS_DENIED`. No se acepta un businessId enviado por el cliente.

Ambas rutas comparten los siguientes parámetros:

| Parámetro                    | Tipo / valores                                                             | Por defecto        |
| ---------------------------- | -------------------------------------------------------------------------- | ------------------ |
| from, to                     | YYYY-MM-DD, obligatorios; rango máximo existente de 366 días de diferencia | —                  |
| locationId                   | ID positivo opcional                                                       | alcance autorizado |
| serviceType                  | TABLE, TAKEAWAY, DELIVERY                                                  | todas              |
| sourceChannel                | IN_PERSON, WHATSAPP, PHONE, PUBLIC_MENU                                    | todos              |
| openedByMembershipId         | ID positivo; empleado que abrió el pedido                                  | todos              |
| categoryId                   | ID positivo de categoría histórica                                         | todas              |
| productId                    | ID positivo de producto                                                    | todos              |
| productSort                  | QUANTITY, AMOUNT                                                           | QUANTITY           |
| productPage, productPageSize | página y tamaño de la tabla por producto                                   | 1, 20              |
| detailPage, detailPageSize   | página y tamaño del detalle de líneas                                      | 1, 20              |
| page, pageSize               | página y tamaño del historial de ventas/pedidos                            | 1, 20              |
| topLimit                     | cantidad del ranking                                                       | 10                 |

Páginas >=1; tamaños 1..100; topLimit 1..50. Omitir filtros de “todos”, no enviar
cadena vacía, cero ni “ALL”. Validación inválida devuelve 400 mediante el manejador
de errores habitual. Categoría y producto se intersectan; una combinación sin
ventas devuelve un informe vacío, no ventas de otra categoría.

Ejemplos:

```http
GET /api/sales-reports/history?from=2026-12-01&to=2026-12-13&locationId=1&categoryId=2
GET /api/sales-reports/history?from=2026-12-01&to=2026-12-13&productId=11&productSort=AMOUNT
GET /api/sales-reports/history/export?from=2026-12-01&to=2026-12-13&locationId=1&categoryId=2
```

## Semántica común de pantalla y Excel

**Cambio de base:** `financialSource` ahora devuelve `SALES`. Todas las secciones
del informe usan `sales.sold_at` en la zona horaria del negocio, con ambos días
del filtro incluidos. Antes, parte de la pantalla usaba cierre del pedido y el
Excel usaba venta; ahora ambos usan venta. Cambiar textos “órdenes cerradas” por
“ventas” y mostrar `history.sales[].soldAt` como fecha principal, no closedAt.

- Se excluyen ventas VOIDED. Se incluyen COMPLETED y las ventas devueltas parcial
  o totalmente. No se incluyen pagos anticipados todavía sin venta final.
- Filtrar un producto afecta solo sus líneas, nunca suma la cuenta completa.
- Modalidad y canal son los snapshots de la venta; el filtro de empleado conserva
  su significado existente: quien abrió la orden, no necesariamente quien cobró.
- Categoría/producto/nombres proceden del snapshot de cada línea vendida. No se
  consulta la categoría actual del catálogo ni se excluyen productos inactivos.
- Productos se agrupan por `(productId,categoryId)`. Si un producto cambió de
  categoría, puede aparecer en dos filas. Los nombres agrupados usan un nombre
  histórico determinista; el detalle conserva el nombre de cada línea original.
- El ranking `topProducts` y el líder de Excel agregan por productId, sumando sus
  categorías históricas incluidas para no fragmentar al producto más vendido.
- Solo aparecen productos con ventas en el periodo/alcance, no un inventario de
  productos con cero ventas. Líneas con categoría null se incluyen en “Todas”.
- QUANTITY ordena unidades vendidas antes de devoluciones; AMOUNT ordena importe
  vendido con impuestos antes de devoluciones. Empates por IDs, orden estable.
- Todas las devoluciones registradas de esas ventas se deducen, incluso si se
  registraron después del periodo seleccionado. No es un informe de movimientos
  de devoluciones por su fecha. Los valores pueden cambiar al registrarse una
  devolución posterior; el XLSX refleja el estado al generarse.
- Propinas se excluyen de los importes de productos. No es un informe de caja ni
  de dinero entregado; no se incluyen cambio ni medios de pago en estos totales.
- El neto de cabecera (`net_subtotal - discount_total`) y el impuesto de cabecera
  se asignan a las líneas antes de aplicar filtros. Reparto proporcional al neto
  e impuesto originales; fallback por cantidad si la base es cero. Diferencias de
  acumulados redondeados a 6 decimales conservan exactamente los totales.
- Costos originales menos costos restaurados realmente a inventario. Devolver
  dinero sin reponer inventario no revierte el costo. Costos desconocidos dejan
  costo/utilidad/margen null en el grupo afectado, no cero. Utilidad es bruta.
- Número de ventas cuenta ventas distintas; no sumar conteos de filas por producto
  para obtenerlo, porque una venta puede contener varios productos.
- Cada respuesta JSON y cada archivo se leen dentro de su propia transacción de
  solo lectura REPEATABLE READ, evitando mezclas de datos dentro de la respuesta.
  Dos solicitudes separadas pueden reflejar cambios comerciales entre ellas.

## Respuesta JSON

Se conservan `generatedAt`, `business`, `scope`, `period`, `summary`,
`profitability`, `byServiceType`, `bySourceChannel`, `byLocation`, `topProducts`
y `history`. Todos ya responden a los filtros de línea y a fecha de venta.
`history.sales[]` añade `saleId`, `soldAt` (UTC ISO) y `effectiveTotal`; los campos
anteriores permanecen, pero salesTotal/unitsSold/itemCount corresponden solo a
las líneas coincidentes. El ticket promedio es el importe filtrado dividido entre
ventas distintas, no necesariamente el total de la cuenta completa.

Nuevo `data.analysis`:

```ts
interface Totals {
  quantitySold: number;
  quantityRefunded: number;
  netQuantity: number;
  orderCount: number;
  averageTicket: string;
  salesTotal: string; // neto vendido + impuesto, antes de devoluciones
  discountTotal: string; // descuento asignado, sin impuestos
  taxTotal: string; // impuesto vendido antes de devoluciones
  netSalesBeforeRefunds: string; // neto después de descuentos
  refundedNetAmount: string;
  refundedTotal: string; // devolución con impuestos
  effectiveNetSales: string;
  effectiveTotal: string; // venta efectiva con impuestos
  costOfGoodsSold: string | null;
  grossProfit: string | null;
  grossMarginPercentage: string | null; // porcentaje; puede ser negativo, no fracción
  unknownCostLineCount: number;
}
interface ProductRow extends Totals {
  productId: string;
  productName: string;
  categoryId: string | null;
  categoryName: string | null;
}
interface DetailRow extends ProductRow {
  saleId: string;
  saleItemId: string;
  orderId: string;
  soldAt: string;
  locationId: string;
  locationName: string;
  serviceType: string;
  sourceChannel: string;
}
interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
interface Analysis {
  dateBasis: "SOLD_AT";
  categoryBasis: "SALE_SNAPSHOT";
  refundBasis: "ALL_RECORDED_REFUNDS_OF_SELECTED_SALES";
  filters: {
    categoryId: string | null;
    productId: string | null;
    productSort: "QUANTITY" | "AMOUNT";
  };
  summary: Totals;
  products: { rows: ProductRow[]; pagination: Pagination };
  detail: { rows: DetailRow[]; pagination: Pagination };
  filterOptions: {
    categories: { id: string; name: string }[];
    products: { id: string; name: string; categoryId: string | null }[];
  };
}
```

`filterOptions` usa periodo, sede, modalidad, canal y empleado autorizados. Las
categorías ignoran selección de categoría/producto; las opciones de producto
respetan categoryId e ignoran productId. Así no se reduce el selector al producto
actual. Los metadatos y totales no dependen de las páginas. Opciones del mismo
producto en varias categorías deben tener clave compuesta y pueden deduplicarse
por ID en el selector “Todas las categorías”, manteniendo las filas históricas.

Ejemplo ficticio de summary para una categoría en cuenta mixta con devolución:

```json
{
  "quantitySold": 5,
  "quantityRefunded": 1,
  "netQuantity": 4,
  "orderCount": 2,
  "averageTicket": "45.600000",
  "salesTotal": "91.200000",
  "discountTotal": "6.000000",
  "taxTotal": "7.200000",
  "netSalesBeforeRefunds": "84.000000",
  "refundedNetAmount": "27.000000",
  "refundedTotal": "29.400000",
  "effectiveNetSales": "57.000000",
  "effectiveTotal": "61.800000",
  "costOfGoodsSold": "25.000000",
  "grossProfit": "32.000000",
  "grossMarginPercentage": "56.14",
  "unknownCostLineCount": 0
}
```

## Excel

El botón existente sigue llamando `/history/export` con los filtros APLICADOS.
El servidor ignora paginación para la descarga e incluye todos los resultados,
no solo ranking/topLimit ni la página visible. Tres hojas:

1. **Resumen**: negocio, fechas/zona/moneda, filtros, base del informe, líder del
   ranking y totales/cobertura de costos.
2. **Por producto**: producto/categoría, cantidades, ventas distintas, importes,
   descuentos, impuestos, devoluciones, venta efectiva, costo, utilidad y margen.
3. **Detalle**: una fila por línea original de venta, con IDs venta/pedido/línea,
   fecha local, sede, modalidad/canal y las mismas métricas de la línea.

No exporta el PDF ni imprime. No deducir datos de la página visible del frontend.
IDs y nombres son texto; importes se escriben numéricos cuando caben en la
precisión de 15 dígitos significativos de Excel; si no, texto para conservarlos.
Desconocidos se escriben vacíos, con advertencia de cobertura. Encabezados fijos,
autofiltros y formato de impresión horizontal para tablas.

Presentación: bordes finos en el rango usado, filas alternadas, cantidades enteras,
importes con dos decimales visibles (sin redondear los datos guardados), porcentajes
con símbolo y resultados destacados en Resumen. “Por producto” y “Detalle” incluyen
una fila **TOTAL GENERAL**, fuera del autofiltro de datos. Los valores aditivos
usan SUM sobre el detalle cuando se conserva la precisión numérica; ventas únicas
y margen global enlazan al Resumen para no duplicar ventas ni sumar porcentajes.
Los totales de costo/utilidad/margen permanecen vacíos cuando faltan costos.
Los totales corresponden al filtro completo exportado, no a los filtros locales
que el lector pueda aplicar posteriormente dentro de Excel.

Muestra ficticia, sin base de datos:
`node --import tsx src/scripts/generate-sales-excel-preview.ts`.

Máximo 20.000 líneas de detalle. Si se supera, **422
SALES_EXPORT_LIMIT_EXCEEDED** con mensaje para reducir periodo/filtros; no devuelve
un archivo truncado. Las validaciones de negocio/sede y permiso son compartidas
con JSON. Manejar errores JSON aunque se haya solicitado un blob.

## Validación y despliegue

Pruebas: `node --test tests/product-sales.integration.test.cjs` (MySQL temporal
aislado). Cubren filtros/intersecciones, cuenta mixta, snapshots, descuentos y
redondeo, devoluciones con/sin reposición, null de costos, permisos/multinegocio,
paginación, XLSX completo, límite de exportación y límites horarios.

No hay migración ni cambio de datos. Desplegar backend primero y actualizar
frontend para consumir `analysis`, usar soldAt y corregir títulos de indicadores.
