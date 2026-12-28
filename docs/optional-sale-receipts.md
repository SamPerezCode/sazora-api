# Recibo opcional por operación

Los últimos pasos de cobro de mesa, finalización de Caja rápida, cierre de pedidos
entregados y verificación de pagos anticipados muestran **Imprimir recibo de pago**.
La casilla comienza marcada. Al desmarcarla, el botón indica que se finalizará sin
imprimir. La opción afecta exclusivamente el recibo para el cliente; las comandas
de preparación conservan su flujo y configuración.

La venta, los pagos, el cierre y el comprobante digital se conservan. El documento
puede consultarse o imprimirse posteriormente desde sus acciones existentes.
La selección de imprimir sigue respetando la configuración del punto de venta.

Para ventas finalizadas, la intención local se guarda antes de enviar el cierre.
Una elección sin recibo queda omitida incluso al recuperar una respuesta perdida.
Antes de registrar la venta puede cambiarse la elección; una venta o trabajo ya
registrado conserva su identidad y no se vuelve a solicitar automáticamente.

En pagos anticipados, `POST /orders/:orderId/payments/verify-and-confirm` admite
`printReceipt?: boolean`. El valor se guarda como `autoPrintRequested` dentro del
snapshot existente del comprobante, en la misma transacción del pago. Un valor
`false` excluye el disparador `ADVANCE_PAYMENT` de las consultas y reintentos,
sin excluir `KITCHEN_DOCUMENT`. La elección forma parte del hash idempotente;
cambiarla en una solicitud ya enviada no permite registrar otro pago.

Los clientes y snapshots anteriores que omiten el campo mantienen su comportamiento.
No requiere una migración de base de datos ni modifica recibos históricos.

Validación: 12 pruebas de integración de anticipos en MySQL aislado, pruebas de
servicios de impresión y anticipos, y pruebas de interacción de los formularios
de mesa, Caja rápida, recoger y domicilio.
