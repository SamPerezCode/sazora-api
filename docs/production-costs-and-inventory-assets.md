# Costos adicionales, maquinaria y valor conjunto

Implementación del backend. Requiere 086 después de 085 antes del despliegue. No recalcula producciones anteriores, no revalúa existencias históricas y no convierte equipos en insumos o artículos vendibles.

## Producción

Los contratos existentes aceptan `additionalCosts` opcional:

```json
{
  "additionalCosts": [
    {
      "concept": "Gas",
      "amount": "8000.00",
      "costType": "ACTUAL",
      "notes": null
    },
    {
      "concept": "Energía eléctrica",
      "amount": "5000.00",
      "costType": "ESTIMATED",
      "notes": "Estimado para este lote"
    }
  ]
}
```

Máximo 50 líneas; concepto obligatorio (1–120 caracteres), importe positivo como cadena decimal (hasta 12 enteros y 2 decimales), tipo ACTUAL o ESTIMATED (por defecto ACTUAL), nota opcional/nula de hasta 500 caracteres. El importe es del lote completo, no por unidad.

| Operación                                  | Permiso                     | Comportamiento                                                                                                                                   |
| ------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| POST `/api/production`                     | `production.quick.create`   | Conserva locationId, inputs, outputs, notes; omitir costos equivale a [].                                                                        |
| POST `/api/production-orders`              | `production.orders.manage`  | Conserva receta, planta, lote y demás campos; guarda costos del lote en borrador.                                                                |
| PUT `/api/production-orders/:id`           | `production.orders.manage`  | Conserva version y edición solo en DRAFT. Omitir additionalCosts conserva lo guardado; [] lo elimina.                                            |
| POST `/api/production-orders/:id/complete` | `production.orders.execute` | Conserva version, inputs y outputs. Omitir additionalCosts utiliza los guardados; enviarlo los sustituye, incluso []. Solo completa IN_PROGRESS. |

Los costos se editan en borrador o se ajustan en el formulario final al completar. No se modifican después de completar, ni se escalan automáticamente al cambiar batchQuantity: corresponden al lote completo que se está editando y requieren revisión del usuario.

`Costo total = costo histórico de insumos consumidos + suma de costos adicionales`. Se reparte entre productos con los porcentajes existentes. El costo unitario y promedio ponderado incorporan ese resultado; el último resultado recibe el remanente exacto del redondeo. Se conserva el descuento físico de insumos. Gastos y movimiento se guardan en la misma transacción; si falla un registro se revierte todo.

No crea artículos Gas/Luz, salidas de existencias para esos conceptos, pagos ni movimientos de caja. Los productos vendidos después utilizan el costo histórico resultante por el mecanismo existente de ventas. No recalcula ganancias de ventas anteriores.

GET `/api/production/:id` y la respuesta de creación conservan `data.production` y agregan:

```json
{
  "additionalCosts": [
    {
      "concept": "Gas",
      "amount": "15.00",
      "costType": "ESTIMATED",
      "notes": null
    }
  ],
  "costSummary": {
    "materialCost": "100.000000",
    "additionalCost": "15.000000",
    "estimatedAdditionalCost": "15.000000",
    "totalCost": "115.000000",
    "hasEstimatedCosts": true
  }
}
```

El detalle de la orden (`data.productionOrder`, GET `/api/production-orders/:id`) devuelve esos campos cuando se completó. Antes de completar contiene additionalCosts planificados y costSummary:null. La lista de órdenes devuelve additionalCosts, pero el desglose definitivo se consulta en el detalle. Los registros históricos sin desglose también tienen costSummary:null; esto no borra sus costos de movimientos existentes ni significa costo cero.

Los informes de órdenes y el rendimiento conservan `actualInputCost` como consumo de materiales y `producedInventoryValue` como valor de productos (incluidos los costos adicionales). `totalResourceCost` refleja este último más el desperdicio declarado por el mecanismo existente. Las variaciones de insumos siguen comparando materiales, sin mezclar gas/luz con cantidades consumidas. La producción rápida mantiene su representación existente de movimientos; no se inventa una orden con receta.

## Maquinaria y equipos

Nuevo módulo `/api/inventory-assets`. Un registro representa una unidad identificable, incluso para mesas o herramientas. No aparece en recetas, saldos consumibles ni ventas. No genera compra, pago o depreciación automática.

Autenticación JWT de usuario; negocio de la sesión y acceso validado a ubicación de inventario. Leer/listar: `inventory.assets.read`. Crear/editar/trasladar/dar de baja: `inventory.assets.manage`. La migración asigna ambos permisos a ADMIN; los demás roles necesitan asignación explícita según la operación.

| Método | Ruta                             | Respuesta                                                  |
| ------ | -------------------------------- | ---------------------------------------------------------- |
| GET    | `/api/inventory-assets`          | `data.assets` y `data.pagination`                          |
| GET    | `/api/inventory-assets/:assetId` | `data.asset` y `data.events`                               |
| POST   | `/api/inventory-assets`          | 201 nuevo / 200 recuperación; `data.created`, `data.asset` |
| PUT    | `/api/inventory-assets/:assetId` | 200, `data.created:false`, `data.asset`                    |

Filtros de lista: locationId, category, status, search (nombre/código/serie), page (1 por defecto), pageSize (30 por defecto, máximo 100). Usuario global puede listar todas; usuario restringido usa su ubicación predeterminada o una asignada. No puede consultar ni trasladar equipos de otro negocio o de una ubicación no autorizada.

Cuerpo de creación:

```json
{
  "idempotencyKey": "eec69ebf-ec7f-44a5-af1c-6c38d083ce5f",
  "locationId": "2",
  "code": "HOR-001",
  "name": "Horno principal",
  "category": "OVEN",
  "status": "OPERATIONAL",
  "acquisitionDate": "2026-12-12",
  "acquisitionCost": "4500000.00",
  "brand": null,
  "model": null,
  "serialNumber": null,
  "notes": null,
  "retirementReason": null
}
```

code obligatorio y único por negocio, máximo 80 caracteres; name obligatorio, máximo 160. Categorías: OVEN, MACHINERY, FURNITURE, TOOL, OTHER. Estados: OPERATIONAL, MAINTENANCE, RETIRED. Status omitido significa OPERATIONAL. AcquisitionDate opcional/nula (YYYY-MM-DD válido). AcquisitionCost opcional/nulo (desconocido); cero es un valor conocido válido. Brand/model máximo 100, serialNumber 120, notes 1000, retirementReason 500.

POST requiere UUID estable antes de enviar; repetir misma clave/cuerpo recupera el equipo actual sin duplicar. Cuerpo distinto con la misma clave devuelve 409 INVENTORY_ASSET_KEY_CONFLICT. No generar otra clave para recuperar una respuesta perdida. Código/solicitud duplicados concurrentes pueden devolver 409 INVENTORY_ASSET_DUPLICATE: consultar antes de volver a registrar.

PUT es reemplazo de campos: enviar todos los datos que se desean conservar y `version` actual (entero), sin idempotencyKey. Campos opcionales omitidos se vacían; no cambiar valores por accidente. Si se cambió en otra sesión: 409 INVENTORY_ASSET_VERSION_CONFLICT y recargar antes de guardar. Retirar exige retirementReason no vacío. Trasladar usa el mismo PUT cambiando locationId; se comprueban origen y destino. No existe DELETE: las bajas conservan historial y costo adquirido. Un cambio queda junto con su evento en la misma transacción.

Asset agrega `id` UUID, `businessId`, `version`, `createdAt`, `updatedAt` a los campos guardados. Eventos contienen id, membershipId, eventType, detail:{before,after}, createdAt. EventType implementados: CREATED, UPDATED, TRANSFERRED, RETIRED. Si una edición combina traslado y baja, el evento RETIRED conserva ambos cambios en before/after.

Otros errores: 400 de validación; 403 FORBIDDEN/LOCATION_ACCESS_DENIED; 404 INVENTORY_ASSET_NOT_FOUND/LOCATION_NOT_FOUND; 409 INVENTORY_ASSET_LOCATION_UNAVAILABLE. Las ubicaciones destino de escritura deben estar activas y habilitadas para inventario.

## Resumen compatible

GET `/api/inventory-reports/summary?locationId=2`, permiso existente `inventory.reports.read`. Sin ubicación usa el alcance global o predeterminado según permisos existentes. No recibe filtro de fechas: es el estado actual.

Conserva intactos `summary` y `byLocation`, incluido `summary.totalInventoryValue` que sigue representando existencias. Agrega `data.investment`:

```json
{
  "basis": "CURRENT_STOCK_PLUS_ACTIVE_EQUIPMENT_ACQUISITION",
  "stockValue": "3000000.000000",
  "knownStockValue": "3000000.000000",
  "equipmentAcquisitionValue": "7000000.000000",
  "knownEquipmentAcquisitionValue": "7000000.000000",
  "totalRecordedValue": "10000000.000000",
  "knownRecordedValue": "10000000.000000",
  "isComplete": true,
  "unvaluedStockCount": 0,
  "unvaluedAssetCount": 0,
  "activeAssetCount": 4,
  "byItemType": [
    {
      "category": "RAW_MATERIAL",
      "itemCount": 3,
      "knownValue": "3000000.000000",
      "value": "3000000.000000",
      "unvaluedCount": 0
    }
  ],
  "byAssetCategory": [
    {
      "category": "OVEN",
      "itemCount": 4,
      "knownValue": "7000000.000000",
      "value": "7000000.000000",
      "unvaluedCount": 0
    }
  ],
  "byLocation": [
    {
      "location": { "id": "2", "code": "PLANTA", "name": "Planta" },
      "stockValue": "3000000.000000",
      "knownStockValue": "3000000.000000",
      "equipmentAcquisitionValue": "7000000.000000",
      "knownEquipmentAcquisitionValue": "7000000.000000",
      "totalRecordedValue": "10000000.000000",
      "knownRecordedValue": "10000000.000000",
      "isComplete": true,
      "unvaluedStockCount": 0,
      "unvaluedAssetCount": 0,
      "activeAssetCount": 4
    }
  ]
}
```

Existencias incluye RAW_MATERIAL, SEMI_FINISHED, FINISHED_GOOD y RESALE_GOOD, sin sumar sus compras históricas. Categorías vacías se omiten en los arrays; cero conocido es válido. itemCount de existencias representa registros artículo/ubicación, no suma de unidades de medidas diferentes. Equipos suma valor de adquisición de OPERATIONAL y MAINTENANCE; RETIRED se excluye. No deprecia equipos ni estima precio de reventa.

Si existen costos desconocidos, stockValue/equipmentAcquisitionValue se vuelven null en el componente afectado, totalRecordedValue=null e isComplete=false. Los campos known* conservan la suma de datos valorados. Mostrar «Valor conocido» y «Valoración incompleta», nunca costo cero para lo desconocido. No modificar silenciosamente summary.totalInventoryValue para meter maquinaria: los clientes anteriores siguen recibiendo su dato original.

El total es una aproximación del valor registrado que conserva el negocio, **no una suma de toda la inversión histórica ni una valoración de mercado**. No sumar de nuevo compras del período, costos de producción, ventas o materia prima ya consumida. El material transformado sale de su existencia y pasa al valor del producto; el total no cuenta ambos a la vez.

`investment.byLocation` incluye ubicaciones que solo tengan equipos. La comparación anterior sigue en byLocation; para el diseño ampliado utilizar investment.byLocation. Los filtros de fechas existentes siguen afectando compras, producción y actividad; no el valor actual de existencias/equipos.

## Migración y pruebas

086 añade un campo JSON nullable a production_orders y tres tablas independientes: production_cost_details, inventory_assets e inventory_asset_events. Los registros anteriores se conservan, sin ajustes históricos ni pagos o impresiones automáticos.

Pruebas: `node --test tests/production-assets.integration.test.cjs`. Usa MySQL temporal con libro de inventario real, pruebas de rollback, costos sin adicionales y repartos, órdenes/versiones, equipos/auditoría/permisos y resumen completo/incompleto. Nunca carga .env ni toca datos reales.

Migración 086 aplicada y verificada el 12 de diciembre de 2026 en `sazora_db` mediante el túnel 13306. Las tres tablas quedaron vacías; no se registraron equipos ni producciones reales. No volver a ejecutar en esa base. Falta desplegar el código del backend y conectar el frontend.
