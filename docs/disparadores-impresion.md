# Enlace de acciones de Sazora Web con impresión

Implementado en código; requiere **084 después de 083 y despliegue**. No aplicado
en producción. No se enviaron trabajos ni operaciones comerciales de producción
durante este desarrollo.

## Responsabilidad única

**Sazora Web solicita los tres disparadores.** El backend no genera trabajos por
eventos de confirmación, pagos ni cierre. El frontend debe usar `/print-triggers`
para estos disparadores, no además `/print-jobs`. El agente no crea trabajos:
consulta los comprometidos en la cola con el protocolo existente, sin cambios.

Cada petición de impresión es independiente y posterior a la operación comercial.
No hay suscriptores Socket.IO ni callbacks de impresión dentro de sus transacciones.
Por ello no se necesita un outbox de eventos comerciales en esta implementación.
Un trabajo admitido queda durable en las tablas de 083 con auditoría atómica.

Web debe persistir una intención local **antes** de iniciar la acción comercial,
vinculada a usuario/negocio/sede/orden. Después guarda los identificadores de los
documentos, el ancho y el resultado del disparador. Tras recargar, concilia el
resultado comercial y reanuda solo el documento/impresión pendiente. No recupera
intenciones de otros usuarios ni imprime historial completo al montar pantallas.
Si el navegador cierra antes de solicitar impresión, no hay un productor servidor
que la cree por él: la intención local se reanuda cuando Web vuelva a estar activa.
Impresión totalmente independiente del navegador requeriría otro diseño con outbox
en las transacciones comerciales; no se presenta como implementado.

## Qué existía y qué cambia

Existían emisión de precuentas/comprobantes, registros de comanda por versión,
PDF, `print-jobs`, reservas, agente, destinos y resultados físicos. No estaban
conectados a las acciones comerciales de la UI.

Ahora existen configuración opt-in por sede y un endpoint que admite el disparador,
valida modo persistido/pago/versión y devuelve el mismo trabajo inicial en reintentos,
incluso si se había creado manualmente con otra clave. Nunca reinicia su estado.
Los documentos y sus PDF se mantienen. Se permite documentar una cancelación total
como MODIFICATION solo si la orden está CANCELLED, versión >1 y todas las líneas
de cocina ya están CANCELLED. No modifica la cancelación, inventario ni pagos.
El PDF existente ya muestra `CANCELADO - NO PREPARAR` para esas líneas.

Los modos operativos existentes del backend son PRINT_ONLY y PRINT_AND_SCREEN.
Esta implementación **no añade SCREEN_ONLY**. Un modo persistido desconocido/null
no habilita impresión. Desactivar `kitchenAutoPrintEnabled` desactiva este disparador,
sin cambiar reglas de preparación/entrega de la orden ni simular un nuevo modo.

## Configuración

Autenticación: sesión personal actual. Nunca credencial del agente en el navegador.

`GET /api/print-trigger-settings?locationId=1`, permiso `print.jobs.read` y acceso a sede.

200:

```json
{
  "status": "success",
  "data": {
    "settings": {
      "businessId": "1",
      "locationId": "1",
      "kitchenAutoPrintEnabled": false,
      "saleReceiptAutoPrintEnabled": false,
      "kitchenPaperWidth": 80,
      "saleReceiptPaperWidth": 80
    }
  }
}
```

Sin fila configurada, ambos flags son false y anchos 80. Esto evita activar todas
las sedes o imprimir historial al desplegar. El papel real requiere perfil validado.

`PUT /api/print-trigger-settings`, permiso `print.settings.manage` y acceso a sede:

```json
{
  "locationId": "1",
  "kitchenAutoPrintEnabled": true,
  "saleReceiptAutoPrintEnabled": true,
  "kitchenPaperWidth": 80,
  "saleReceiptPaperWidth": 80
}
```

Body completo estricto, anchos únicamente 58/80. 200 con la misma estructura anterior.
Configurar genera auditoría `PRINT_TRIGGER_SETTINGS_UPDATED`, no trabajos. Destinos
e impresoras se siguen configurando con las rutas existentes (incluida la ruta de
dispositivo), independientemente de estos flags.

## Contrato del disparador

`POST /api/print-triggers`, sesión personal, `print.jobs.create` y permiso documental
(`orders.read` o `kitchen.tickets.read`) más acceso a la sede real del documento.

Comanda emitida para envío inicial, adición, modificación o cancelación:

```json
{
  "trigger": "KITCHEN_DOCUMENT",
  "source": {
    "type": "KITCHEN_TICKET_PRINT",
    "kitchenTicketId": "21",
    "kitchenTicketPrintId": "19"
  },
  "paperWidth": 80
}
```

Precuenta, únicamente al pulsar **Imprimir precuenta**:

```json
{
  "trigger": "PREBILL_PRINT",
  "source": {
    "type": "PREBILL",
    "orderId": "23",
    "prebillId": "52ae2e5d-341a-477c-bc94-bf57e98a379b"
  },
  "paperWidth": 80
}
```

Comprobante ya emitido tras venta pagada:

```json
{
  "trigger": "PAID_SALE",
  "source": {
    "type": "SALE_RECEIPT",
    "saleId": "16",
    "receiptId": "<UUID de comprobante emitido>"
  },
  "paperWidth": 80
}
```

IDs ilustrativos del historial: no ejecutarlos como nuevas pruebas en producción.
No enviar destino, negocio, sede ni idempotencyKey. El backend deriva el destino
del documento: área real para comandas, CUSTOMER_DOCUMENTS para los otros.
La identidad `requestKey` es un UUID determinista del negocio/tipo/ID documental/ancho.
Reenviar el mismo body conserva la misma identidad tras recarga, timeout o reinicio.

200 significa que se evaluó la petición, **no que salió papel**:

```json
{
  "status": "success",
  "data": {
    "trigger": "PREBILL_PRINT",
    "source": { "type": "PREBILL", "orderId": "23", "prebillId": "<UUID>" },
    "destination": { "kind": "CUSTOMER_DOCUMENTS" },
    "paperWidth": 80,
    "requestKey": "<UUID estable derivado>",
    "outcome": "QUEUED",
    "created": true,
    "job": {
      "jobId": "<UUID>",
      "state": "QUEUED",
      "document": { "sha256": "<hash>", "byteLength": 3948 }
    },
    "issue": null
  }
}
```

`job` contiene **el manifiesto completo de contrato 1**, documentado en
`docs/impresion-remota.md`; arriba se abrevia solo para facilitar lectura.

| outcome  | created | job                                                           | issue                                                          |
| -------- | ------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| QUEUED   | true    | Manifiesto del nuevo trabajo                                  | null                                                           |
| EXISTING | false   | Manifiesto del trabajo inicial existente, en su estado actual | null                                                           |
| SKIPPED  | false   | null                                                          | `{code,message}` explicando desactivación o modo no imprimible |
| BLOCKED  | false   | null                                                          | `{code,message}` del impedimento de impresión                  |

Un trabajo existente se devuelve antes de reevaluar configuración: desactivar el flag,
cambiar destino o completar/devolver la venta no hace desaparecer su resultado ni
crea otra impresión. EXISTING con FAILED_BEFORE_SEND, OUTCOME_UNKNOWN o CANCELLED
no se transforma en QUEUED. Copia adicional = acción de reimpresión explícita.

Para nuevas comandas: flag de cocina activo; modo **guardado en la orden** PRINT_ONLY
o PRINT_AND_SCREEN; registro INITIAL/MODIFICATION; versión documental igual a la
actual. No lee el modo actual de sede para reinterpretar la orden. Copias REPRINT
no se admiten como impresión automática inicial.

Para nuevos comprobantes: flag de recibos activo; venta COMPLETED; orden CLOSED con
pago CONSUMED; total positivo y paid_total persistido >= total. Se comprueba estado,
sin recalcular importes ni crear operaciones. La liquidación comercial existente
admite varios medios de pago; un abono parcial no es venta completada. La verificación
de un anticipo sin venta final no dispara PAID_SALE.

Anchos automáticos deben coincidir con la configuración y con el PDF emitido. No se
convierte un archivo emitido ni se aplica compensación de escala.

Se valida la política antes de preparar el PDF y otra vez dentro de la transacción
que crea el trabajo. La coordinación se comparte con configuración, asignaciones y
reservas. Si falla la auditoría de creación se revierte trabajo/artefacto; se puede
repetir la solicitud documental, sin repetir la operación comercial ya completada.

## Errores y mensajes

SKIPPED en HTTP 200:

- PRINT_TRIGGER_DISABLED.
- PRINT_KITCHEN_MODE_NOT_PRINTABLE.

BLOCKED en HTTP 200, entre otros:

- PRINT_TRIGGER_WIDTH_MISMATCH: ancho distinto a política de sede.
- PRINT_KITCHEN_VERSION_STALE: no enviar una versión vieja como actualización nueva.
- PRINT_TRIGGER_REPRINT_REQUIRED: usar flujo de copia explícita.
- PRINT_SALE_NOT_PAID: venta/orden/pago no cumplen precondiciones.
- PRINT_DESTINATION_UNASSIGNED / PRINT_DESTINATION_UNAVAILABLE.
- PRINT_PRINTER_UNAVAILABLE / PRINT_PROFILE_MISMATCH.
- PRINT_DOCUMENT_INVALID / PRINT_SOURCE_RELATION_INVALID.

El formato de `issue` es `{code,message}`. No se devuelve éxito comercial desde este
endpoint: su resultado procede de la petición comercial anterior y debe mantenerse
separado en el estado de Web.

400 VALIDATION_ERROR (con errors), 401 autenticación, 403 permisos/acceso y 404
PRINT_SOURCE_NOT_FOUND usan el middleware normal. Un 500 inesperado sigue siendo
INTERNAL_SERVER_ERROR: consultar/reenviar el mismo disparador documental. Jamás
reanudar la impresión repitiendo cobro, pago, cancelación o confirmación.

UI: «Venta registrada. Impresión pendiente»; «Trabajo encolado»;
«No se pudo encolar: revisa el destino»; «Auxiliar finalizado; papel sin verificar»;
«Resultado incierto: requiere revisión». No «Impreso» por POST/GET o exit code 0.

## Secuencia exacta desde las acciones existentes

### Cocina

1. Web persiste intención de la acción normal. Envía la operación comercial existente
   una sola vez. Confirmación: `POST /api/orders/:orderId/confirm`, sin body, respuesta
   200 `data:{order,kitchenTickets}`. Adiciones/cancelaciones mantienen sus contratos.
2. Tras éxito o recuperación confirmada, consultar
   `GET /api/orders/:orderId/kitchen-history`: `data.kitchenHistory` incluye modo
   persistido, tickets con id, currentVersion, preparationAreaId, items y prints.
3. Si no corresponde imprimir, no emitir registro por el automatismo. Si corresponde,
   para cada ticket afectado recuperar el registro INITIAL/MODIFICATION de esa versión.
   Si falta: `POST /api/kitchen-tickets/:id/prints`, body
   `{reason:null,printerName:null}` para inicial; modificaciones requieren motivo no
   vacío, por ejemplo el motivo real de la adición/cancelación. 201 `data.print`.
   Permiso actual `kitchen.tickets.print`. No crear REPRINT para eludir duplicado.
4. Ante timeout o 409 KITCHEN_TICKET_VERSION_ALREADY_PRINTED, recuperar
   `GET /api/kitchen-tickets/:id/prints` → `data.prints` y encontrar la versión/tipo
   esperados. La recuperación de impresión inicial no debe pulsar «Reimprimir».
5. Solicitar KITCHEN_DOCUMENT con los dos IDs del **mismo** registro y ancho configurado.
   Enviar una solicitud por registro/área; deduplicar respuestas realtime de la misma
   intención. No se generan nuevas intenciones por visitar la pantalla o recibir un
   evento repetido. MODIFICATION conserva resumen completo actualizado, no solo delta.

### Precuenta

1. Visualizar/descargar solo utiliza emisión/GET documental, nunca `/print-triggers`.
2. Al pulsar Imprimir, usar el documento emitido seleccionado. Si se necesita emitirlo:
   `POST /api/orders/:orderId/prebills`, `{idempotencyKey:"<UUID persistido>",paperWidth:80}`.
   201/200 `data:{created,prebill}`. Conservar `prebill.id` y ancho.
3. Solicitar PREBILL_PRINT. Recuperación usa mismo documento/body; no emitir UUID nuevo
   para reintentar. Un documento viejo es una fotografía: si cambió la cuenta, informar
   y emitir una precuenta nueva mediante acción consciente, no modificar la anterior.
4. GET `/api/orders/:orderId/prebills/:prebillId` → data.prebill;
   GET mismo path + `/pdf` para vista previa; `?download=1` para descarga. Ningún GET imprime.

### Cobro

1. Mantener liquidación comercial actual: `POST /api/sales`, con el body existente
   validado `{orderId,cashSessionId?,commercialCustomerId?,payments:[...]}`; 201 data.sale.
   No volver a enviarlo para imprimir. Si había anticipo VERIFIED, el flujo comercial
   consume ese pago y no se envían pagos nuevos. No tomar `POST /orders/:id/close` como
   prueba suficiente de venta pagada: ese endpoint solo cambia el estado de orden.
2. Si se pierde la respuesta comercial, consultar la orden y recuperar la venta por
   su orderId en `GET /api/sales?locationId=...&page=...&pageSize=100`, recorriendo páginas
   hasta encontrar coincidencia. **El listado actual no admite filtro orderId.**
   No asumir que ausencia en primera página permite cobrar otra vez; dejar conciliación.
3. Con saleId real completado y política activa, emitir/recuperar:
   `POST /api/sales/:saleId/receipt`, `{paperWidth:80}` según política.
   201/200 `data:{created,currentSaleStatus,receipt}`. Unicidad documental por venta/ancho.
   GET misma ruta `?paperWidth=80` recupera `data:{currentSaleStatus,receipt}`.
   Un timeout de emisión permite repetir esta emisión documental, no el cobro.
4. Solicitar PAID_SALE con sale.id y receipt.id reales. No usar orderId como saleId.
   No disparar al abrir/cerrar modal, verificar un anticipo o registrar un pago rechazado.

### Copias y revisión

Usar las rutas de trabajos de 083: GET `/api/print-jobs/:jobId` recupera job/attempts/events;
POST `/api/print-jobs/:jobId/reprints` con `{idempotencyKey:"<UUID estable de la copia>",reason}`
crea otro trabajo ligado al original, preservando PDF. No llamar además `/print-triggers`
para esa copia. FAILED_BEFORE_SEND admite retry explícito con motivo; OUTCOME_UNKNOWN
requiere detener/conciliar ejecución y decisión manual antes de cualquier copia.
PHYSICALLY_CONFIRMED sigue requiriendo confirmación personal; modo automático del agente
no cambia el significado de sus estados.

## Despliegue y aceptación

1. Aplicar **084 una vez**, con 083 ya aplicada. No repetir 083.
2. Desplegar backend; comprobar GET de configuración con sesión autorizada.
3. Registrar/asignar impresoras y validar perfiles en agente; habilitar modo automático
   allí explícitamente. Habilitar flags por sede solo al iniciar prueba controlada.
4. Integrar Web según `docs/prompt-frontend-impresion-automatica.md`.
5. Prueba manual autorizada desde UI: confirmar un pedido de prueba → una comanda por
   área; adición → solo nueva versión afectada; vista PDF → ningún trabajo; Imprimir
   precuenta → uno; cobrar con resultado confirmado → un recibo; recarga/reintento →
   mismos IDs sin reenviar. Probar destinos compartidos y separados y papel real.
6. El entorno de tests levanta MySQL privado, aplica 083+084 y usa fixtures. Prueba
   concurrencia, recuperación, políticas, destino/impresora, pago incompleto, cancelación,
   fallos transaccionales y ausencia de repetición comercial. No prueba la UI todavía
   ni certifica tamaño físico del controlador. Ejecutar `npm run test:printing`.
