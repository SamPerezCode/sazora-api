Integra las acciones normales de Sazora Web con el agente automático existente.
Revisa primero el frontend actual y reutiliza sus acciones comerciales y componentes.
Trabaja por etapas con ejemplos pequeños. No rehagas lo que ya funciona ni uses
Lovable para estos cambios. No realices operaciones de producción durante tests.

El backend ya implementa en código estos contratos; requieren migración 084 después
de 083 y desplegar esta actualización. No repitas 083. No inventes rutas ni interpretes
un 404 como fallo del agente sin comprobar qué versión del backend está desplegada.

RESPONSABILIDAD ÚNICA

Web es el único solicitante de los tres disparadores. El backend no crea trabajos
desde eventos comerciales; el agente solo consume la cola. Para estas acciones usa
POST /api/print-triggers, NO llames además POST /api/print-jobs. No dupliques el envío
entre handler de botón, respuesta HTTP, efecto React, evento realtime y recuperación.
Navegador → Sazora API con sesión personal. Nunca conexión directa al agente ni su
credencial en frontend. El agente automático ya no exige confirmación por documento.

CONFIGURACIÓN POR SEDE

GET /api/print-trigger-settings?locationId=<id>
200 data.settings:
{businessId,locationId,kitchenAutoPrintEnabled,saleReceiptAutoPrintEnabled,
kitchenPaperWidth,saleReceiptPaperWidth}

PUT /api/print-trigger-settings (permiso print.settings.manage):
{
"locationId":"<id>",
"kitchenAutoPrintEnabled":true,
"saleReceiptAutoPrintEnabled":true,
"kitchenPaperWidth":80,
"saleReceiptPaperWidth":80
}
Devuelve 200 data.settings con valores persistidos. Sin configuración ambos flags
son false y anchos 80. Añade controles mínimos en la configuración de impresión de
la sede, respetando permisos y estilos existentes. Guardar configuración no imprime.
Solo 58/80; no convertir archivos a 72 ni compensar escala. Usa IDs reales y catálogos.

Los modos operativos actuales del backend son PRINT_ONLY y PRINT_AND_SCREEN; no
existe SCREEN_ONLY en su contrato. No añadas ese valor a peticiones comerciales.
Desactivar impresión automática de cocina no cambia reglas de preparación/entrega.
Respeta kitchenWorkflowMode persistido en la orden, no solo configuración actual.

COCINA: ENVÍO INICIAL, ADICIONES, MODIFICACIONES Y CANCELACIONES

1. Conserva la operación comercial actual. Confirmar pedido sigue siendo
   POST /api/orders/:orderId/confirm, sin body; data:{order,kitchenTickets}.
   No reenvíes esa operación para reparar impresión.
2. Tras resultado confirmado, consulta GET /api/orders/:orderId/kitchen-history.
   data.kitchenHistory contiene kitchenWorkflowMode y tickets con id,
   preparationAreaId,currentVersion,items,prints. Identifica solo tickets/versiones
   afectados por ESA acción; no imprimas todo el historial al abrir un modal.
3. Si política activa y modo persistido PRINT_ONLY/PRINT_AND_SCREEN, recupera el
   registro documental INITIAL/MODIFICATION de la versión. Si falta:
   POST /api/kitchen-tickets/:kitchenTicketId/prints
   Body inicial: {"reason":null,"printerName":null}.
   Modificación/adición/cancelación: reason real no vacío, printerName:null.
   201 data.print. El servidor decide INITIAL o MODIFICATION según versión.
   MODIFICATION representa resumen completo actualizado, no delta adicional.
4. Timeout o 409 KITCHEN_TICKET_VERSION_ALREADY_PRINTED: GET
   /api/kitchen-tickets/:kitchenTicketId/prints → data.prints y encuentra versión y
   tipo esperados. No llames reprint para recuperar una respuesta perdida.
5. Con los IDs relacionados del mismo registro:
   POST /api/print-triggers
   {
   "trigger":"KITCHEN_DOCUMENT",
   "source":{"type":"KITCHEN_TICKET_PRINT","kitchenTicketId":"<id>","kitchenTicketPrintId":"<print.id>"},
   "paperWidth":80
   }
   Usa el ancho configurado de cocina. El destino lo deriva el backend del área real.
6. Cancelación total: tras éxito, el backend permite emitir MODIFICATION final solo
   si la orden está CANCELLED, versión >1 y TODAS las líneas de cocina CANCELLED.
   El PDF conserva las líneas y dice CANCELADO - NO PREPARAR. No conviertas esa acción
   en otro pedido ni otra preparación. Si no hay comanda/versiones, no inventes IDs.

PRECUENTA: ACCIÓN EXPLÍCITA

Conserva vista previa y descarga. Ninguna debe llamar /print-triggers.
Conecta únicamente el botón Imprimir precuenta a PREBILL_PRINT.
Si se necesita emitir documento: POST /api/orders/:orderId/prebills con
{idempotencyKey:"<UUID persistido para esa emisión>",paperWidth:80}.
201/200 data:{created,prebill}. Conserva prebill.id/ancho en la intención.
Después:
{
"trigger":"PREBILL_PRINT",
"source":{"type":"PREBILL","orderId":"<id>","prebillId":"<UUID emitido>"},
"paperWidth":80
}
No crear ventas ni pagos. GET /api/orders/:orderId/prebills/:prebillId devuelve
data.prebill; mismo path + /pdf es vista previa, ?download=1 descarga. GET no imprime.
Si cambió la cuenta, informa que el documento es una fotografía y ofrece emitir uno
nuevo conscientemente. No uses un nuevo documento para eludir idempotencia de un retry.

COMPROBANTE DESPUÉS DEL COBRO

Conserva la liquidación actual y sus pagos divididos por medios. POST /api/sales
devuelve data.sale. No cambies su payload ni vuelvas a cobrar para reparar impresión.
Solo cuando la venta está confirmada y el flag saleReceiptAutoPrintEnabled está activo:
POST /api/sales/:saleId/receipt con {paperWidth:80} según ancho configurado.
201/200 data:{created,currentSaleStatus,receipt}. Emisión idempotente por venta/ancho.
GET misma ruta ?paperWidth=80 recupera data.receipt/currentSaleStatus.
Después:
{
"trigger":"PAID_SALE",
"source":{"type":"SALE_RECEIPT","saleId":"<sale.id>","receiptId":"<receipt.id>"},
"paperWidth":80
}
No confundas venta y orden. El backend exige venta COMPLETED, orden CLOSED,
paymentStatus CONSUMED y pago persistido suficiente. Un anticipo VERIFIED por sí solo
no es venta terminada. Pago rechazado/pendiente, abono parcial o cierre de ventana
no imprimen comprobante pagado. POST /orders/:id/close por sí solo no demuestra pago.

IDEMPOTENCIA Y RECUPERACIÓN

Antes de iniciar la operación comercial persiste una intención local durable,
vinculada a usuario/negocio/sede/orden y tipo de acción. Luego guarda documentos,
versiones, ancho, requestKey y jobId conforme llegan. Sin tokens en ese almacenamiento.
Al volver a abrir Web, concilia solo intenciones pendientes de ese usuario autorizado;
no escanees ventas/historial para imprimir automáticamente todo lo que no tenga trabajo.

El backend no genera por eventos ni tiene un outbox comercial en este diseño. Si
Web se cierra antes de solicitar el disparador, se reanuda al regresar. No prometas
que se imprimirá mientras todos los navegadores estén cerrados sin haberse encolado.

POST /print-triggers NO recibe idempotencyKey, negocio, sede ni destino. La identidad
requestKey la deriva el backend de negocio/tipo/ID del documento/ancho. Repetir el
mismo body devuelve el mismo trabajo, incluso creado antes manualmente. Conservar
documento/ancho es esencial. No emitir otro documento ni cambiar ancho/IDs tras timeout.
Para emitir precuentas sí se conserva su idempotencyKey existente. Para una copia
física explícita sí se genera/persiste una clave nueva de esa copia y su motivo.

Si se pierde respuesta comercial: consulta orden/historial antes de actuar. Para
recuperar saleId, GET /api/sales?locationId=...&page=...&pageSize=100 y buscar coincidencia
de orderId recorriendo páginas. El listado NO admite filtro orderId. No encontrarla
en primera página no autoriza repetir cobro: dejar conciliación si no se puede probar.

HTTP 200 DEL DISPARADOR

data siempre contiene trigger,source,destination,paperWidth,requestKey,outcome,
created,job,issue.

- QUEUED: created:true,job completo,issue:null. Trabajo encolado, no papel confirmado.
- EXISTING: created:false,job completo,issue:null. Leer job.state; no relanzar.
- SKIPPED: created:false,job:null,issue:{code,message}. Política desactivada/modo no imprimible.
- BLOCKED: created:false,job:null,issue:{code,message}. Resolver solo la impresión.

job usa el manifiesto existente: jobId,state,printerId,destination,source,document
(artifactId,byteLength,sha256,pdfPageWidthMm,downloadPath...),execution y timestamps.
No utilices downloadPath de dispositivo desde el navegador; la vista PDF utiliza
las rutas documentales de usuario existentes.

Errores de impresión en issue: PRINT_TRIGGER_WIDTH_MISMATCH,
PRINT_KITCHEN_VERSION_STALE,PRINT_TRIGGER_REPRINT_REQUIRED,PRINT_SALE_NOT_PAID,
PRINT_DESTINATION_UNASSIGNED,PRINT_DESTINATION_UNAVAILABLE,
PRINT_PRINTER_UNAVAILABLE,PRINT_PROFILE_MISMATCH y demás conflictos documentales.
400/401/403/404 y 500 conservan el formato normal {status:"error",code,message}.
Ante 500/timeout repite el disparador documental con el MISMO body para conciliar;
nunca la operación comercial. No reintentes BLOCKED en bucle: mostrar causa y una
acción para resolver/reintentar la solicitud de impresión original.

UX Y ESTADOS

Separa estado comercial del estado de impresión. Ejemplos:
“Venta registrada. Impresión pendiente”.
“Trabajo encolado”.
“La venta está registrada; revisa la impresora asignada”.
“Auxiliar finalizado; papel sin verificar”.
“Resultado incierto: requiere revisión”.

GET /api/print-jobs/:jobId → data:{job,attempts,events}; consultar no imprime.
EXECUTION_FINISHED no equivale a PHYSICALLY_CONFIRMED. Confirmación física sigue siendo
personal. El agente en modo automático no pide confirmación por cada documento.
OUTCOME_UNKNOWN: no reenviar ni crear otro documento; conciliar papel/auxiliar/spooler.
EXISTING con CANCELLED/FAILED_BEFORE_SEND/OUTCOME_UNKNOWN mantiene ese estado.

REIMPRESIÓN EXPLÍCITA

POST /api/print-jobs/:jobId/reprints
{idempotencyKey:"<UUID persistido de esta copia>",reason:"<motivo>"}.
201/200 data:{created,job}; PDF idéntico, nuevo trabajo vinculado al original.
No llamar además /print-triggers. No crear una copia por montar un componente.
FAILED_BEFORE_SEND admite POST /api/print-jobs/:jobId/retry {reason} con acción humana.
OUTCOME_UNKNOWN no admite retry automático: requiere resolución manual existente.
Mantén permisos actuales de lectura/creación/reimpresión y consulta de documentos.

PRUEBAS Y ACEPTACIÓN

Con API simulada primero y luego ejemplo de prueba explícitamente autorizado:

- Confirmar pedido: un trabajo por registro documental/área afectada.
- Adición/cancelación: versión nueva correcta; modificación conserva resumen completo.
- Preview/descarga: cero trabajos nuevos.
- Imprimir precuenta: uno; doble clic/reintento/recarga: mismo jobId.
- Cobro completado con política activa: un comprobante real y un trabajo.
- Pago rechazado/parcial/pendiente o flag desactivado: cero trabajos automáticos.
- Respuesta perdida comercial: consulta, sin repetir cobro ni pedido.
- Destino sin asignar, impresora inactiva o ancho incompatible: éxito comercial
  conservado, causa visible y reparación de impresión separada.
- Caja/Barra comparten impresora; Cocina puede usar otra; sin fallback automático.
- Resultado incierto no relanza; copia adicional requiere acción/motivo explícitos.
- Reinicio de Web recupera intención local, no imprime historial de otros usuarios.

Entrega archivos cambiados, pruebas y ejemplo concreto. El backend y agente ya
existen; esta tarea termina de conectar las acciones normales de la UI.
