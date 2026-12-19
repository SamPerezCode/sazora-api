# Corrección de costo por ubicación

Nueva acción «Corregir costo» con autenticación de usuario y el permiso existente
`inventory.valuation.manage`. Se respeta el negocio y el acceso a la ubicación.
No altera cantidades, mínimos, unidad base, compras, movimientos, producciones ni
ventas históricas. Actualiza el costo y valor de las existencias actuales y guarda
un evento COST_CORRECTION de forma atómica.

## Contrato

`PUT /api/inventory-items/:inventoryItemId/locations/:locationId/cost-correction`

```json
{
  "idempotencyKey": "c9475357-668a-4caa-b28d-33dec09329ae",
  "unitCost": "5.32",
  "expectedQuantity": "5000.000",
  "expectedUnitCost": "26600.000000",
  "expectedInventoryValue": "133000000.000000",
  "reason": "Se ingresó el costo del paquete como costo por gramo"
}
```

Ejemplo ilustrativo. No reenviar para corregir nuevamente el artículo real.
Los importes son cadenas sin separadores de miles. La cantidad admite tres
decimales; los importes seis. El cálculo usa enteros escalados, redondeo HALF_UP
a seis decimales y control del límite de DECIMAL(24,6).

Respuesta 200: `{status:"success",data:{created,balance,valuationEvent}}`.
`balance` conserva el contrato de saldos por ubicación. El evento incluye `id`,
`inventoryItemId`, `locationId`, `eventType`, `quantitySnapshot`,
`previousAverageUnitCost`, `newAverageUnitCost`, `previousInventoryValue`,
`newInventoryValue`, `reason`, `createdByMembershipId` y `createdAt`.

La clave y el cuerpo original deben conservarse para recuperar respuestas
perdidas: mismo usuario y contenido devuelve el mismo evento con `created:false`.
El saldo devuelto es el actual; el evento conserva los datos de la corrección.
Otro contenido o usuario con esa clave devuelve 409 INVENTORY_COST_KEY_CONFLICT.

La transacción bloquea ubicación, artículo y saldo, comprueba cantidad/costo/valor
esperados, y actualiza el valor e inserta el evento juntos. Si cambió el saldo:
409 INVENTORY_COST_BALANCE_CHANGED; actualizar y revisar una nueva acción.
Un fallo de auditoría revierte el cambio del costo.

Solo admite artículos y ubicaciones activos con existencia positiva ya valorada.
El costo debe ser positivo y diferente del actual. Errores: 400 validación o
INVENTORY_COST_VALUE_TOO_LARGE; 401 sin sesión; 403 sin permiso o acceso a sede;
404 artículo, sede o saldo inexistente; 409 INVENTORY_ITEM_INACTIVE,
INVENTORY_COST_CORRECTION_NOT_AVAILABLE o INVENTORY_COST_NOT_CHANGED.

`GET /api/inventory-items/:inventoryItemId/locations/:locationId/valuation-events`
usa el mismo permiso y devuelve
`{status:"success",data:{valuationEvents:[]}}`: últimos 50 eventos, reciente primero,
sin hashes internos.

## Frontend y despliegue

En el menú de existencias aparece «Corregir costo» para saldos elegibles y usuarios
autorizados. La ubicación debe elegirse al partir del consolidado. Se puede
ingresar costo por unidad base o valor total de la existencia. La vista previa y
confirmación muestran cantidad conservada, costo y valor anterior/nuevo y motivo
obligatorio. El historial se consulta en el mismo formulario. La confirmación
conserva su clave al enviar y usa el bloqueo de duplicados/resultados inciertos de
WriteModal. Consultar y corregir costos no genera pagos ni impresiones.

Migración `088_inventory_cost_corrections.sql`: dos columnas opcionales y una clave
única en inventory_valuation_events, sin modificar eventos anteriores. Aplicada y
verificada en producción después de respaldar y restaurar las tablas afectadas
en un MySQL aislado. Desplegar backend antes del frontend. Las bases de desarrollo
necesitan aplicar 088 una vez para probar esta función.

Vitina (artículo 7, ubicación 2) fue corregida con el mismo servicio y una clave
estable: conserva 5000 g, cuesta 5.320000 COP/g y vale 26600.000000 COP.
El evento guarda responsable, motivo y valores originales. Se verificó que los
movimientos históricos y la cantidad global no cambiaron. Respaldo y evidencia
privados: backups/vitina-cost-correction-20261219/.

Pruebas: HTTP/MySQL aislado de concurrencia, idempotencia, permisos, saldo obsoleto,
precisión y rollback; frontend de cálculos, permisos, contrato y formulario,
además de regresiones de inventario y producción. Sin operaciones de producción.
