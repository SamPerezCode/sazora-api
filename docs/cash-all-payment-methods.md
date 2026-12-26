# Caja: medios de pago y actualización del turno

Resumen, Conciliación y Arqueo muestran entradas, anulaciones, devoluciones y neto
por medio de pago. Movimientos combina el registro físico de efectivo con los
cobros y reembolsos no efectivos, incluyendo fecha, responsable y referencia.
La consulta no crea movimientos ni modifica el cálculo de efectivo esperado.
El importe contado y la diferencia de cierre siguen siendo solo efectivo físico.

`GET /api/cash-sessions/:id/reconciliation` conserva sus campos y añade
`paymentActivity`. La autorización existente valida negocio y ubicación antes
de consultar pagos. Cada fila contiene una identidad por origen, tipo de evento,
medio, importe positivo, referencia, responsable, fecha y origen.

Los pagos anticipados se atribuyen al turno de su lote de pago; al convertirse en
venta se excluye la copia de `sale_payments`, incluso si el cierre del pedido
ocurre en otro turno. Las ventas antiguas sin anticipo conservan sus pagos.
Anulaciones y devoluciones de ventas se atribuyen al turno registrado en su
operación. Las devoluciones de anticipos con turno asignado usan ese turno.
Cuando un reembolso no efectivo antiguo no tiene turno asignado, se vincula al
turno del anticipo original y la pantalla identifica esa atribución explícitamente.

Los totales por medio se calculan a partir del mismo detalle mostrado, con
aritmética decimal exacta. El saldo bancario inicial no se conoce: el neto mostrado
es el importe cobrado menos lo anulado/devuelto vinculado al turno.
La actividad comercial por ventas se mantiene separada de los cobros/anticipos.

Las consultas de la pantalla conservan datos previos mientras actualizan dentro
del mismo negocio, empleado, permisos, ubicaciones y turno. Un cambio de token
manteniendo esa autorización ya no desmonta la página. Un cambio de identidad o
autorización descarta los datos anteriores. No se persisten saldos financieros
en almacenamiento del navegador. Una carga inicial sigue consultando al servidor.

Pruebas: `tests/cash-payments.integration.test.cjs` usa MySQL temporal y cubre
efectivo separado, anticipos/cierre en distinto turno, deduplicación, devoluciones,
precisión y límites por negocio/ubicación. El frontend tiene pruebas de resumen,
arqueo, movimientos, turnos cerrados y conservación de la vista durante una
actualización o error de conexión. No requiere migraciones de base de datos.
