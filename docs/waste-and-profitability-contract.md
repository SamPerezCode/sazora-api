# Mermas, desperdicios y rentabilidad

Implementado en backend y frontend. Migración **087_inventory_waste_reporting.sql**
aplicada el 16 de diciembre de 2026 a la base conectada `sazora_db` mediante el
túnel local 13306. Se conservaron los 85 movimientos existentes. No volver a
ejecutarla en esa base. Otras instalaciones deben aplicarla una vez después de 086
y antes de desplegar este backend. No se ha desplegado esta versión automáticamente.

## Registrar una merma

Se reutiliza `POST /api/inventory-movements`, permiso
`inventory.movements.create`, sesión personal habitual, alcance por negocio y
sede asignada. No se crea un nuevo tipo de movimiento ni una venta.

```json
{
  "locationId": "1",
  "movementType": "WASTE",
  "wasteReasonCode": "QUALITY_LOSS",
  "externalReference": "MER-001",
  "notes": "Panes que perdieron calidad y se retiraron de exhibición",
  "lines": [
    {
      "inventoryItemId": "101",
      "direction": "OUT",
      "quantity": "5",
      "notes": null
    }
  ]
}
```

IDs de ejemplo. `wasteReasonCode` solo se acepta para WASTE:

| Código           | Motivo                   |
| ---------------- | ------------------------ |
| EXPIRED          | Vencimiento              |
| QUALITY_LOSS     | Pérdida de calidad       |
| DAMAGED          | Daño                     |
| UNUSABLE_SURPLUS | Sobrante no aprovechable |
| OTHER            | Otro                     |

Si un cliente anterior omite el campo, el nuevo retiro se guarda como OTHER.
Movimientos anteriores y otros productores de movimientos que no asignan un
código mantienen NULL en la base y aparecen como UNSPECIFIED, “Sin clasificación
registrada”, en el informe. No se deduce el motivo a partir del texto histórico.
UNSPECIFIED es un filtro de consulta, no un motivo permitido al crear retiros.

El texto `notes` sigue siendo obligatorio y se conserva. Todas las líneas del
movimiento comparten el motivo estructurado; registrar movimientos separados si
las causas son distintas. Las salidas solo admiten dirección OUT y no admiten un
costo manual: usa el promedio vigente y conserva el costo definitivo del retiro.
Un retiro total utiliza el valor restante del saldo para evitar residuos de
redondeo. Se mantienen las validaciones existentes de stock, valoración y acceso.

Respuesta 201 habitual `{status:"success",data:{movement}}`. La lectura y el
listado de movimientos añaden `wasteReasonCode: string|null`. Registrar la salida,
su código y las líneas ocurre en la misma transacción del movimiento existente.
No reintentar automáticamente un POST ambiguo: esta operación manual existente
no incorpora una clave de idempotencia nueva. Consultar los movimientos antes de
volver a registrar una operación cuyo resultado se perdió.

## Informe JSON y Excel

- `GET /api/inventory-reports/waste`
- `GET /api/inventory-reports/waste/export`

Ambos requieren `inventory.reports.read`, autenticación de usuario y alcance por
negocio/sede. Los usuarios sin alcance global usan su sede predeterminada o una
sede asignada; otra sede devuelve 403 LOCATION_ACCESS_DENIED. No aceptan businessId
del cliente. Incluyen plantas y puntos de venta habilitados para inventario.

Parámetros compartidos:

| Parámetro       | Contrato                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------- |
| from, to        | Obligatorios, YYYY-MM-DD, inclusive en la zona del negocio, hasta 366 días de diferencia |
| locationId      | Opcional; todas las ubicaciones para acceso global                                       |
| inventoryItemId | Opcional; artículo de inventario, no productId del catálogo comercial                    |
| reasonCode      | Opcional; los cinco códigos anteriores o UNSPECIFIED                                     |
| page, pageSize  | Por defecto 1/20; página >=1, tamaño 1..100                                              |

Ejemplo:
`GET /api/inventory-reports/waste?from=2026-12-01&to=2026-12-16&locationId=1&reasonCode=QUALITY_LOSS`

El JSON `{status:"success",data:report}` contiene:

```ts
interface WasteSummary {
  movementCount: number; // operaciones distintas
  lineCount: number; // líneas retiradas
  unvaluedLineCount: number;
  knownLossCost: string; // suma de costos conocidos
  lossCost: string | null; // null si falta cualquier costo
}
interface WasteReport {
  generatedAt: string;
  business: {
    id: string;
    name: string;
    currencyCode: string;
    timezone: string;
  };
  scope:
    | { type: "BUSINESS"; location: null }
    | {
        type: "LOCATION";
        location: { id: string; code: string; name: string };
      };
  period: { from: string; to: string; timezone: string };
  dateBasis: "WASTE_RECORDED_AT";
  costBasis: "RECORDED_INVENTORY_COST";
  filters: { inventoryItemId: string | null; reasonCode: string | null };
  reasonOptions: { code: string; name: string }[];
  summary: WasteSummary;
  byUnit: { baseUnit: string; quantity: string }[];
  byReason: (WasteSummary & { reasonCode: string })[];
  byLocation: (WasteSummary & {
    locationId: string | null;
    locationName: string | null;
  })[];
  byItem: (WasteSummary & {
    inventoryItemId: string;
    inventoryItemName: string;
    baseUnit: string;
    quantity: string;
  })[];
  history: {
    pagination: {
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
    };
    rows: {
      movementId: string;
      movementLineId: string;
      inventoryItemId: string;
      inventoryItemName: string;
      baseUnit: string;
      quantity: string;
      locationId: string | null;
      locationName: string | null;
      reasonCode: string;
      reason: string | null;
      lineNotes: string | null;
      unitCost: string | null;
      lossCost: string | null;
      costStatus: string;
      createdAt: string;
      createdByMembershipId: string;
      createdByName: string;
      externalReference: string | null;
      sourceType: string | null;
      sourceId: string | null;
    }[];
  };
}
```

Se consultan únicamente líneas OUT de movimientos WASTE, por `im.created_at`.
Ajustes, ventas, devoluciones y transferencias no se convierten en mermas. No se
unen al informe de producción para volver a sumar el mismo retiro. Se utiliza el
costo histórico de cada línea valorada; ni costo promedio actual ni precio de venta.

No se suman unidades, kilos y litros en una cifra de cantidad general: se agrupan
en byUnit. El importe monetario sí se consolida dentro de la moneda del negocio.
Los totales y agrupaciones representan todo el filtro, independientemente de la
página del historial. Las consultas se realizan en una transacción de solo lectura
REPEATABLE READ. Un costo desconocido no se convierte en cero ni en pérdida parcial.

La exportación devuelve XLSX con Resumen, Por artículo y Detalle, con bordes y
totales monetarios. No suma cantidades de unidades diferentes ni conteos repetidos
de movimientos entre artículos. Descarga todas las líneas del filtro, ignorando
la paginación. Máximo 20.000 líneas; exceso: **422 WASTE_EXPORT_LIMIT_EXCEEDED**,
sin entregar un archivo truncado. Consultar o descargar no registra movimientos.

## Ajuste del informe de ventas

`GET /api/sales-reports/history` incorpora
`data.profitability.wasteAdjustment` y el mismo objeto en
`data.analysis.wasteAdjustment`. El Excel de ventas muestra ambas cifras nuevas
en Resumen. Se mantienen la utilidad bruta y las métricas de ventas existentes.

```ts
interface WasteAdjustment {
  status: "AVAILABLE" | "INCOMPLETE_COSTS" | "NOT_COMPARABLE";
  reason: "SALES_ONLY_FILTERS" | "PRODUCT_ATTRIBUTION_UNAVAILABLE" | null;
  dateBasis: "WASTE_RECORDED_AT";
  lossCost: string | null;
  knownLossCost: string | null;
  unvaluedLineCount: number | null;
  profitAfterWaste: string | null;
}
```

- Sin filtros exclusivamente comerciales: se restan los retiros registrados en el
  mismo periodo y sede a la utilidad bruta, dentro de la misma transacción de
  lectura de ventas. En alcance global se incluyen también las plantas.
- `AVAILABLE`: ambos costos completos, `profitAfterWaste = grossProfit - lossCost`.
  Si no hay mermas el costo es cero. Puede haber un resultado negativo y también
  puede haber pérdidas en un periodo sin ventas.
- `INCOMPLETE_COSTS`: falta un costo de venta o de merma. El resultado ajustado
  permanece null. knownLossCost muestra solo la parte conocida de las mermas.
- `NOT_COMPARABLE`: hay filtro de producto/categoría o modalidad/canal/empleado
  vendedor. No se atribuyen pérdidas generales a un subconjunto de ventas. Todas
  las cifras de ajuste quedan null y reason explica por qué. Las métricas de
  ventas filtradas siguen disponibles. Los vínculos actuales producto-insumo no
  permiten asignar con rigor una merma histórica a un producto comercial.

No se llama utilidad neta: aún faltan otros gastos del negocio. No se vuelve a
descontar el costo completo de producir o transferir el lote. Ventas y retiros
reconocen cada salida física una sola vez a través de sus movimientos existentes.
La utilidad bruta de una venta puede incorporar devoluciones posteriores, según
la semántica existente del reporte de ventas; el ajuste de mermas usa la fecha del
retiro en el periodo solicitado.

## Frontend integrado

- Pestaña “Mermas y desperdicios” en Dashboard e informes para usuarios con
  inventory.reports.read y acceso al módulo actual de informes.
- Selector propio de ubicaciones de inventario, incluidas plantas; fechas,
  artículo y motivo; cifras de pérdida completa/conocida, retiros y costos pendientes.
- Cantidades por unidad, pérdidas por artículo y motivo, historial paginado y
  detalle del registro, descarga Excel con los filtros aplicados.
- Rentabilidad añade “Mermas y desperdicios al costo” y “Resultado después de mermas”.
  Explica filtros no comparables y costos incompletos sin mostrar ceros inventados.
- El modal local de inventario añade el motivo estructurado cuando se elige WASTE.
- Se mantienen los estilos y componentes actuales; no se necesita un diseño
  independiente en Lovable para integrar estos cambios.

## Validación y despliegue

Pruebas backend: `tests/product-sales.integration.test.cjs` amplía los casos de
retiro real en MySQL aislado, valoración histórica, permisos, filtros, pérdida
ajustada, unidades diferentes, costos desconocidos, Excel y motivo obligatorio.
`tests/production-assets.integration.test.cjs` aplica también 087 en su base temporal.
Frontend: `tests/waste-report.test.tsx` y regresión de informes/inventario.

La migración ya está aplicada en la base conectada. Falta desplegar ambas versiones
para publicar la funcionalidad. No se registraron desperdicios reales ni se
modificaron pagos, ventas o existencias de producción durante las pruebas.
