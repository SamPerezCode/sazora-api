# Anticipos, preparación y comprobante para recoger/domicilios

Implementado en esta versión. Requiere la migración `085_create_advance_payment_receipts.sql` después de 084 y desplegar el backend. La migración no genera documentos históricos ni trabajos. Ninguna operación comercial de este flujo encola impresiones: el frontend solicita cada disparador por separado.

## Operaciones HTTP

Todas usan el JWT del usuario Sazora (`Authorization: Bearer ...`), nunca la credencial del agente. El negocio proviene de la sesión y la sede de la orden; se valida el acceso del usuario. Solo TAKEAWAY y DELIVERY. TABLE conserva su flujo.

| Método y ruta                                              | Permisos requeridos                        | Cuerpo / resultado                                                                                |
| ---------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| POST `/api/orders/:orderId/payments/verify-and-confirm`    | `orders.payments.manage` y `orders.manage` | Pago completo; 201 si se registró, 200 si se recuperó. Puede devolver confirmación pendiente.     |
| POST `/api/orders/:orderId/payments/confirm-preparation`   | `orders.payments.manage` y `orders.manage` | Sin cuerpo o `{}`; 200. Solo recupera/reintenta preparación, no recibe pagos.                     |
| GET `/api/orders/:orderId/advance-payment`                 | `orders.payments.read`                     | 200 con el flujo recuperable, comprobante e identificadores documentales. No confirma ni imprime. |
| GET `/api/orders/:orderId/advance-receipts/:receiptId`     | `orders.payments.read`                     | JSON con `receipt`, `currentDocumentStatus`, `finalSaleId` y `document`.                          |
| GET `/api/orders/:orderId/advance-receipts/:receiptId/pdf` | `orders.payments.read`                     | PDF persistido, `application/pdf`.                                                                |
| POST `/api/print-triggers`                                 | `print.jobs.create` y lectura de la fuente | Contrato ampliado abajo; no repite operaciones comerciales.                                       |

Los GET del comprobante aceptan `paperWidth=58|80` opcional y `download=0|1` (por defecto 0). Sin ancho usan `saleReceiptPaperWidth` de la sede. `download=1` cambia Content-Disposition a attachment en la ruta PDF. Consultar/descargar jamás encola.

El POST existente `/api/orders/:orderId/payments` conserva su contrato y no empieza a confirmar automáticamente. Caja rápida que ya cierra su venta por su flujo actual conserva ese flujo; no llamar ambos caminos para el mismo cobro.

## Pago nuevo

Ejemplo ficticio; sustituir los identificadores por los de la orden/turno/forma de pago actuales. Persistir la clave UUID **antes** del primer POST.

```http
POST /api/orders/101/payments/verify-and-confirm
Content-Type: application/json
```

```json
{
  "cashSessionId": "1",
  "idempotencyKey": "7aebdd38-5e9a-4db2-a980-de669bdf4bb9",
  "payments": [
    {
      "paymentMethodId": "1",
      "amount": "2160.00",
      "tenderedAmount": "3000.00",
      "reference": null,
      "notes": null
    }
  ]
}
```

`payments`: 1–20 líneas; `paymentMethodId` y `amount` obligatorios. Importes positivos en cadenas decimales, máximo dos decimales. `tenderedAmount` opcional, por defecto amount. `reference` y `notes` opcionales/nulos (máximo 120/500 caracteres); referencia obligatoria cuando lo requiere el método.

Para DELIVERY manual se admite `deliveryAddress` (cadena de 1–300 caracteres). Para una orden del menú público se obtiene de su solicitud aceptada si no se envía. Domicilio sin dirección: 400 `ADVANCE_DELIVERY_ADDRESS_REQUIRED`, sin registrar el pago. La dirección se congela en el comprobante. No se interpreta `notes` como dirección. Esta operación no asigna domiciliarios.

El pago y el comprobante con sus dos PDF se guardan en una transacción. Después, una segunda transacción reutiliza la confirmación existente (inventario/reservas), crea las comandas y sus registros INITIAL, y guarda sus referencias. Si esta segunda transacción falla se revierte completa; el pago y el comprobante permanecen.

Respuesta 201, estructura exacta de `data` (IDs ilustrativos):

```json
{
  "status": "success",
  "data": {
    "created": true,
    "payment": {
      "verified": true,
      "currentStatus": "VERIFIED",
      "paymentBatchId": "12",
      "verifiedAt": "2026-12-11T18:00:00.000Z",
      "paidTotal": "2160.00",
      "changeTotal": "840.00"
    },
    "confirmation": { "status": "CONFIRMED", "canRetry": false, "issue": null },
    "order": {
      "id": "101",
      "locationId": "1",
      "status": "CONFIRMED",
      "serviceType": "TAKEAWAY"
    },
    "receipt": {
      "schemaVersion": 1,
      "templateVersion": 2,
      "type": "ADVANCE_PAYMENT_RECEIPT",
      "id": "94a025d3-971a-4bfd-9619-ac1c22e7872b",
      "issuedAt": "2026-12-11T18:00:00.000Z",
      "paperWidth": 80,
      "stateAtIssue": "VERIFIED",
      "paymentBatchId": "12",
      "verifiedAt": "2026-12-11T18:00:00.000Z",
      "business": {
        "id": "1",
        "name": "Negocio ficticio",
        "taxId": null,
        "currencyCode": "COP",
        "timezone": "America/Bogota"
      },
      "location": {
        "id": "1",
        "code": "SEDE-1",
        "name": "Sede ficticia",
        "address": null,
        "phone": null
      },
      "order": {
        "id": "101",
        "statusAtIssue": "OPEN",
        "serviceType": "TAKEAWAY",
        "tableName": null,
        "customerName": "Cliente ficticio",
        "customerPhone": null,
        "deliveryAddress": null
      },
      "logoPngBase64": null,
      "items": [
        {
          "orderItemId": "200",
          "productName": "Producto ficticio",
          "quantity": 1,
          "unitPrice": "2160.00",
          "taxName": "Impuesto de prueba",
          "taxRate": "8.0000",
          "priceIncludesTax": true,
          "lineNetTotal": "2000.000000",
          "lineTaxTotal": "160.000000",
          "lineTotal": "2160.00"
        }
      ],
      "totals": {
        "netSubtotal": "2000.000000",
        "taxTotal": "160.000000",
        "total": "2160.00",
        "discountTotal": "0.00",
        "tipTotal": "0.00",
        "paidTotal": "2160.00",
        "changeTotal": "840.00"
      },
      "payments": [
        {
          "paymentMethodName": "Efectivo",
          "paymentType": "CASH",
          "amount": "2160.00",
          "tenderedAmount": "3000.00",
          "changeAmount": "840.00",
          "reference": null
        }
      ]
    },
    "currentDocumentStatus": "VERIFIED",
    "finalSaleId": null,
    "kitchenDocuments": [
      {
        "kitchenTicketId": "50",
        "kitchenTicketPrintId": "60",
        "preparationAreaId": "1",
        "ticketVersion": 1
      }
    ],
    "printTriggers": [
      {
        "trigger": "KITCHEN_DOCUMENT",
        "source": {
          "type": "KITCHEN_TICKET_PRINT",
          "kitchenTicketId": "50",
          "kitchenTicketPrintId": "60"
        },
        "paperWidth": 80
      },
      {
        "trigger": "ADVANCE_PAYMENT",
        "source": {
          "type": "ADVANCE_PAYMENT_RECEIPT",
          "orderId": "101",
          "paymentBatchId": "12",
          "receiptId": "94a025d3-971a-4bfd-9619-ac1c22e7872b"
        },
        "paperWidth": 80
      }
    ]
  }
}
```

Un registro por lote; la identidad `receipt.id` no cambia con el ancho. Los dos PDF se generan una vez desde el mismo snapshot comercial, con logo y formatos existentes; no se convierte un PDF de un ancho a otro ni se usa 72 mm. Los documentos nuevos usan templateVersion 2 y el título **COMPROBANTE DE PAGO**, sin la línea PAGADO ni la frase «Pago anticipado verificado. No cobrar nuevamente». Se conserva la aclaración de que no es factura electrónica. Los PDF históricos ya persistidos conservan su contenido original.

## Recuperación y resultado parcial

Respuesta perdida: repetir el mismo POST con la misma clave y el mismo cuerpo. Devuelve 200, `created:false`, mismo lote, comprobante y referencias. Los campos de lectura reflejan el estado actual. No genera otro movimiento de caja ni otra confirmación.

Misma clave/cuerpo modificado: 409 `ADVANCE_PAYMENT_KEY_CONFLICT`. Otra clave para una orden ya pagada: 409 `ORDER_ALREADY_PAID`. Clave usada en otra orden: 409 `IDEMPOTENCY_KEY_CONFLICT`. No cambiar de clave para recuperar.

Si la preparación falla, la respuesta sigue siendo 201/200 con `status:success`: el pago existe. Por ejemplo:

```json
{
  "confirmation": {
    "status": "PENDING",
    "canRetry": true,
    "issue": {
      "code": "UNVALUED_INVENTORY_STOCK",
      "message": "Hay existencias pendientes de valoración. El pago está verificado. Reintenta solo la confirmación. No vuelvas a cobrar."
    }
  },
  "kitchenDocuments": []
}
```

Este fragmento sustituye esos campos en la respuesta completa: el comprobante se conserva, `payment.currentStatus` sigue VERIFIED y `printTriggers` no incluye KITCHEN_DOCUMENT. Sí puede incluir el comprobante del pago ya verificado. El motivo queda persistido y se recupera mediante GET.

Botón **Reintentar preparación**, sin formulario de cobro:

```http
POST /api/orders/101/payments/confirm-preparation
Content-Type: application/json

{}
```

200 con la misma estructura, sin `created`. Si ya estaba confirmado devuelve las mismas referencias. No crea otra versión de comanda. Si continúa fallando devuelve PENDING y su motivo. Si no puede reintentarse: 409 `ADVANCE_CONFIRMATION_NOT_AVAILABLE`.

## Disparadores y artefactos

El frontend envía cada objeto de `printTriggers` tal cual a POST `/api/print-triggers`. El disparador nuevo es:

```json
{
  "trigger": "ADVANCE_PAYMENT",
  "source": {
    "type": "ADVANCE_PAYMENT_RECEIPT",
    "orderId": "101",
    "paymentBatchId": "12",
    "receiptId": "94a025d3-971a-4bfd-9619-ac1c22e7872b"
  },
  "paperWidth": 80
}
```

Destino calculado: `{"kind":"CUSTOMER_DOCUMENTS"}`. Se valida relación negocio/sede/orden/lote/comprobante, pago VERIFIED, orden activa, habilitación `saleReceiptAutoPrintEnabled` y ancho `saleReceiptPaperWidth`. Se requiere `print.jobs.create` y `orders.read`. No se suministra agente/impresora desde el frontend.

Comandas conservan KITCHEN_DOCUMENT y las áreas/versiones del registro persistido. El backend rechaza versiones antiguas; nunca sustituir un printId por la versión actual sin una acción del usuario.

Respuesta de disparador 200: `data` contiene `trigger`, `source`, `destination`, `paperWidth`, `requestKey`, `outcome`, `created`, `job`, `issue`. Outcomes existentes: QUEUED, EXISTING, SKIPPED, BLOCKED. La clave se calcula estable por negocio/tipo/documento/ancho. Recupera también trabajos iniciales creados con clave manual previa.

`job.document` conserva contrato: `artifactId`, `mediaType`, `pdfPageWidthMm`, `byteLength`, `sha256`, `sourceSchemaVersion`, `sourceTemplateVersion`, `downloadPath`. El agente descarga `downloadPath` con su credencial de dispositivo usando el protocolo ya implementado. No cambia el protocolo del agente.

Si el agente valida una lista cerrada de `source.type`, añadir `ADVANCE_PAYMENT_RECEIPT` con `orderId`, `paymentBatchId` y `receiptId`. Debe tratarlo como PDF para clientes y conservar downloadPath/SHA-256; no necesita nuevos permisos, otra autenticación ni generar documentos localmente.

GET del comprobante JSON devuelve `data.document = {mediaType:"application/pdf",paperWidth,byteLength,sha256}` además del snapshot y estado. El PDF de usuario requiere JWT del usuario; el downloadPath del trabajo requiere la credencial del agente.

Errores de impresión (issue en BLOCKED/SKIPPED): `PRINT_ADVANCE_NOT_VERIFIED`, `PRINT_TRIGGER_WIDTH_MISMATCH`, `PRINT_TRIGGER_DISABLED`, `PRINT_DESTINATION_UNASSIGNED`, `PRINT_PROFILE_MISMATCH` y los demás errores existentes de impresoras. Permisos/fuentes inexistentes mantienen HTTP 403/404. Un error de impresión no invalida el pago ni solicita repetirlo.

QUEUED y OUTCOME_UNKNOWN recuperan el mismo jobId. EXECUTION_FINISHED significa auxiliar finalizado; solo PHYSICALLY_CONFIRMED acredita confirmación manual del papel. El frontend no convierte estos estados ni vuelve a disparar cobros.

## Cierre, cancelaciones y copias

- Cierre existente: una vez DELIVERED, POST `/api/sales` con `{"orderId":"101","payments":[]}` (`orders.close`). Consume el lote, reutiliza pagos y movimientos de caja; no enviar nuevos pagos. La relación comprobante → lote → venta se consulta mediante `finalSaleId` en el flujo y en el GET del comprobante.
- Si el comprobante anticipado tiene una solicitud válida registrada, o un trabajo relacionado, PAID_SALE devuelve SKIPPED con `PRINT_ADVANCE_RECEIPT_ALREADY_REQUESTED`, sin otro trabajo. Incluye trabajos pendientes, fallidos, cancelados o inciertos; no se interpreta como papel confirmado. No se toca un trabajo final que ya existía.
- Solo emitir el documento no suprime el comprobante final: se diferencia de haber solicitado su impresión. Un disparador válido bloqueado por impresora no asignada conserva la intención para evitar otro comprobante automático al cierre; recuperar ese disparador tras resolver la configuración.
- Devolución del anticipo conserva POST `/api/orders/:orderId/payments/refund` y permiso `orders.payments.refund`; cancelación conserva POST `/api/orders/:orderId/cancel` (`orders.cancel`). Estas operaciones y sus registros existentes conservan trazabilidad. El JSON/PDF original no se reescribe. `currentDocumentStatus` refleja VERIFIED, CONSUMED, REFUNDED o VOIDED del lote.
- Después del cierre, consultar también GET `/api/sales/:saleId` y `/api/sales/:saleId/refunds` con sus permisos existentes para anulaciones/devoluciones de la venta. CONSUMED indica aplicación del anticipo, no ausencia de devoluciones posteriores de la venta.
- Tras devolución/anulación/cancelación, el flujo no propone nuevos disparadores. Un trabajo encolado anteriormente conserva su historial: resolver/cancelar explícitamente el trabajo si corresponde, sin reenvío automático.
- Copia física explícita: POST `/api/print-jobs/:jobId/reprints` (`print.jobs.reprint`), cuerpo `{"idempotencyKey":"UUID_ESTABLE_DE_LA_COPIA","reason":"Motivo de la copia"}`. Usa el artefacto original, no emite otro anticipo. OUTCOME_UNKNOWN requiere resolución previa; QUEUED se consulta, no se duplica. Se mantienen las validaciones de estados del endpoint existente.
- Asignar o reasignar domiciliario no llama print-triggers ni emite otro comprobante.

## Frontend

Usar esta operación coordinada en **Registrar y verificar pago** de pedidos anticipados TAKEAWAY/DELIVERY, tanto del menú público aceptado como manuales. No agregarla a mesas ni al cierre inmediato de caja rápida que ya funciona. No llamar después `/confirm` por separado ni el POST de pagos antiguo para la misma acción.

Persistir clave y cuerpo hasta recuperar el resultado. Un fallo de red muestra **Consultar estado**, no otro cobro. Tras respuesta, conservar las referencias, mostrar el comprobante y enviar los printTriggers desde el flujo explícito de pago/confirmación; no desde efectos de renderizado, cambio de domiciliario ni consultas GET.

Si `confirmation.status=PENDING`, mostrar pago verificado y el motivo; ofrecer **Reintentar preparación** solo si canRetry. No enviar comandas que no estén en la respuesta. La vista previa usa el ancho configurado de la sede, con descarga disponible.

## Pruebas y despliegue

`node --test tests/advance-payment.integration.test.cjs tests/confirm-order.test.cjs tests/delivery-print-only.test.cjs tests/printing.integration.test.cjs`

La prueba nueva inicia su propio MySQL temporal, usa pagos ficticios y no carga .env, no contacta agentes y no imprime. Inventario/reservas se prueban mediante las regresiones existentes; la prueba nueva inyecta fallos controlados en esos límites y usa transacciones reales para pago/comprobante/confirmación/documentos/trabajos.

Aplicar 085 una sola vez y después desplegar. No habilita flags de impresión ni modifica configuración o perfiles de impresoras. Mantener 58/80 mm; no existe conversión nueva a 72 mm. Los anticipos históricos del endpoint antiguo no reciben documentos ni impresiones por la migración.

Aplicación verificada el 11 de diciembre de 2026 en `sazora_db` mediante el túnel local 13306: migración 85 registrada, ambas tablas creadas y vacías. No volver a ejecutarla en esa base. El código debe desplegarse por separado.
