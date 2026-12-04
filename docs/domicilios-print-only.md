# Preparación manual de domicilios PRINT_ONLY

## Diagnóstico y alcance

La recogida existente requiere la orden CONFIRMED y todos los productos de cocina
listos. Las operaciones de Cocina rechazan PRINT_ONLY. La entrega directa de una
orden, por otro lado, la deja DELIVERED, lo que impide continuar el reparto.

Se agrega una **confirmación de preparación separada de la recogida**. El personal
del negocio confirma que todos los productos están físicamente preparados. Esta
acción no representa la entrega al repartidor ni al cliente.

No se consultan las preferencias actuales de la sede: se usa exclusivamente
`orders.kitchen_workflow_mode`, guardado al confirmar. No hay migraciones, permisos
nuevos ni cambios de configuración. No se imprimen comandas, descuentan existencias,
crean ventas o registran pagos mediante esta operación.

## Contrato

`POST /api/deliveries/:deliveryId/confirm-preparation`

Identificador: **id interno del domicilio**, no publicCode, requestId, orderId ni
el código de presentación. Requiere autenticación y **ambos** permisos existentes:
`deliveries.manage` y `orders.manage`. Es una acción del gestor de preparación;
`deliveries.execute` por sí solo no la permite. La identidad se obtiene de la sesión,
no del body. La operación no asigna ni sustituye al domiciliario.

Body exacto (sin propiedades adicionales):

```json
{ "confirmed": true }
```

Solo enviar tras la confirmación física del usuario: «¿Confirmas que todos los
productos del domicilio están preparados y disponibles para el repartidor?».

Condiciones revalidadas dentro de la transacción:

- Negocio de la sesión y acceso a la ubicación de la orden (o acceso global).
- Orden DELIVERY, CONFIRMED, pago VERIFIED, modo guardado PRINT_ONLY.
- Solicitud ACCEPTED y DELIVERY, vinculada a la misma orden, sede y domicilio.
- Reparto PENDING_ASSIGNMENT o ASSIGNED. No requiere tener repartidor para preparar.
- Al menos un producto ACTIVE; cada uno debe tener su producto de comanda y
  comanda correspondientes, misma orden/área y cantidad vigente.
- Los productos activos pueden estar PENDING, IN_PREPARATION o READY. Un producto
  de comanda cancelado/entregado que siga vinculado a una línea ACTIVE es un conflicto,
  no se restaura ni se omite silenciosamente. Las líneas de orden CANCELLED se omiten.

Ejemplo de HTTP 200 (identificadores y fechas ficticios):

```json
{
  "status": "success",
  "data": {
    "preparation": {
      "deliveryId": "200",
      "deliveryStatus": "ASSIGNED",
      "orderId": "100",
      "orderStatus": "CONFIRMED",
      "kitchenWorkflowMode": "PRINT_ONLY",
      "preparationStatus": "READY",
      "alreadyReady": false,
      "readyAt": "2026-12-04T12:00:00.000Z",
      "updatedItemCount": 1,
      "items": [
        {
          "kitchenTicketId": "400",
          "kitchenTicketItemId": "401",
          "orderItemId": "402",
          "preparationStatus": "READY",
          "readyAt": "2026-12-04T12:00:00.000Z"
        }
      ]
    }
  }
}
```

`readyAt` general es la fecha de listo más reciente entre los productos activos.
Se conserva la fecha de los productos que ya estaban READY. No se inventa un
`started_at`; PRINT_ONLY permite READY con inicio nulo. Para los productos modificados
se guardan fecha de listo, actor y una entrada en kitchen_item_status_history.
El estado agregado de cada comanda se calcula desde sus productos, como ya ocurre
en kitchen-history; no se guarda otro estado ni cambia la versión de impresión.

## Repetición, concurrencia y errores

La orden se bloquea antes de validar y modificar sus productos. Dos confirmaciones
simultáneas se serializan: una escribe; la otra devuelve `alreadyReady: true` y
`updatedItemCount: 0`, sin modificar fechas, responsables ni duplicar historiales.
Una repetición después de PICKED_UP devuelve 409: no hace retroceder el reparto.

Una excepción antes del commit revierte toda la preparación. Las notificaciones se
emiten después del commit y son best effort; fallar una notificación no revierte ni
convierte la confirmación guardada en un fallo HTTP. Ante timeout o error incierto,
consultar nuevamente el pedido y kitchen-history antes de decidir un reintento.
Los errores SQL de concurrencia pueden requerir recarga/reintento, sin operaciones
parciales guardadas.

Errores con formato `{ "status": "error", "code": "...", "message": "..." }`:

| HTTP | code                               | Motivo                                                                      |
| ---- | ---------------------------------- | --------------------------------------------------------------------------- |
| 400  | VALIDATION_ERROR                   | Body distinto de confirmed:true o id inválido                               |
| 401  | AUTHENTICATION_REQUIRED            | Sin sesión; la autenticación puede devolver sus errores de token existentes |
| 403  | FORBIDDEN                          | Falta alguno de los dos permisos                                            |
| 403  | LOCATION_ACCESS_DENIED             | Sede fuera del alcance de la sesión                                         |
| 404  | DELIVERY_NOT_FOUND                 | Domicilio inexistente en el negocio                                         |
| 404  | ORDER_NOT_FOUND                    | Orden vinculada inexistente                                                 |
| 409  | ORDER_NOT_DELIVERY                 | La orden no es DELIVERY                                                     |
| 409  | ORDER_REQUIRES_KITCHEN_SCREEN      | Modo distinto de PRINT_ONLY; no se permite saltar Cocina                    |
| 409  | ORDER_NOT_CONFIRMED                | Orden OPEN, DELIVERED, CLOSED o CANCELLED                                   |
| 409  | ORDER_PAYMENT_REQUIRED             | Pago PENDING, REFUNDED, CONSUMED o VOIDED                                   |
| 409  | DELIVERY_CONTEXT_INVALID           | Solicitud/orden/domicilio/sede no coinciden o solicitud no aceptada         |
| 409  | INVALID_DELIVERY_TRANSITION        | El reparto ya fue recogido, iniciado, entregado o cancelado                 |
| 409  | ORDER_HAS_NO_ITEMS                 | Sin productos activos                                                       |
| 409  | DELIVERY_PREPARATION_ITEMS_INVALID | Falta comanda/producto, cantidad o estado incompatible                      |
| 500  | INTERNAL_SERVER_ERROR              | Fallo inesperado; consultar estado persistido antes de repetir              |

## Eventos y actualización del frontend

Cuando hay productos modificados se emiten los eventos **existentes**:

1. `kitchen-ticket:item-status-updated`: por producto modificado, READY y
   `orderDelivered: false`; actualiza las vistas operativas de la orden.
2. `public-order-request:preparation-updated`: por producto modificado, orden
   CONFIRMED y `orderDelivered: false`. No cambia ACCEPTED en la solicitud.
3. `delivery:status-updated`: invalida/refresca Domicilios, gestores y repartidor
   asignado. `previousStatus` y `status` son iguales (PENDING_ASSIGNMENT o ASSIGNED):
   **es un refresco de preparación, no una transición logística**.

En una repetición sin cambios no se vuelven a emitir. El seguimiento público GET
deriva READY de los productos de la orden. Refrescar kitchen-history/orden tras
la respuesta; no deducir que el pedido fue entregado por un evento READY.

## Botones y continuidad

- **Confirmar preparación**: mostrar para DELIVERY PRINT_ONLY, gestor con ambos
  permisos y acceso de sede. Habilitar con CONFIRMED + VERIFIED, reparto pendiente
  de asignación/asignado y productos pendientes válidos. Pedir confirmación explícita.
  Si todos están READY, mostrar «Preparación confirmada», sin ofrecer otra escritura.
- **Asignar repartidor**: conservar la operación y permisos existentes. Preparar no asigna.
- **Marcar recogido**: operación existente `POST /api/deliveries/:deliveryId/pick-up`.
  Solo ASSIGNED + orden confirmada + preparación completa, actor interno asignado
  o gestor externo autorizado y permisos de ejecución existentes.
- **Iniciar domicilio**: `POST /api/deliveries/:deliveryId/start`, solo PICKED_UP.
- **Marcar entregado**: `POST /api/deliveries/:deliveryId/deliver`, solo OUT_FOR_DELIVERY.
  Reparto interno: domiciliario asignado; externo: gestor autorizado. La orden pasa
  a DELIVERED al entregar al cliente, no antes.
- En esos tres pasos se revalida también VERIFIED para PRINT_ONLY, evitando avanzar
  después de devolver el anticipo. Las reglas de PRINT_AND_SCREEN permanecen iguales.
- **Finalizar venta**: usar el flujo comercial existente (`POST /api/sales`, con
  orderId y el anticipo existente; no registrar un segundo pago). CLOSED + CONSUMED.
- Bloquear acciones mientras procesan. Una recogida repetida conserva el error 409
  INVALID_DELIVERY_TRANSITION; recargar y continuar desde el estado guardado.
- `POST /api/orders/:orderId/deliver` devuelve 409
  **ORDER_DELIVERY_WORKFLOW_REQUIRED** para DELIVERY con domicilio vinculado. No usarlo
  para preparar ni entregar ese pedido. Mesas y TAKEAWAY mantienen su comportamiento.

## Validación aislada

Ejecutar `node --test tests/delivery-print-only.test.cjs tests/confirm-order.test.cjs`,
además de typecheck, lint y build. Las pruebas ejecutan repositorios/servicios reales
con un adaptador de base de datos simulado, sin importar el pool real ni acceder a
red. Incluyen READY, reparto, venta que consume el anticipo sin duplicar movimiento
de caja, repeticiones/concurrencia simulada, rollback, permisos, sede, relación,
cancelados, modo con pantalla y entrega de mesas/TAKEAWAY.

No sustituyen una prueba con MySQL/InnoDB y HTTP en un entorno aislado. No se ha
modificado ni reintentado la solicitud 6 / orden 18 / comanda 14 de producción.
Antes de desplegar, comprobar el ciclo HTTP y bloqueos reales con un producto
PREPARE_TO_ORDER y un anticipo ficticio en una base de pruebas dedicada.
