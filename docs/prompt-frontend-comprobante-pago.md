Actualizar los textos visibles del comprobante asociado a ADVANCE_PAYMENT_RECEIPT:

- Título del modal: «Comprobante de pago».
- Descripción: «Documento del pago registrado. No es una factura electrónica».
- Usar «Comprobante de pago» también en botones, mensajes y títulos accesibles correspondientes.
- No mostrar la etiqueta PAGADO ni la frase «Pago anticipado verificado. No cobrar nuevamente» en la presentación del documento.

El backend ya aplica estos cambios al PDF de los documentos nuevos (templateVersion 2), tanto en 58 como en 80 mm y en sus páginas de continuación. Los PDF históricos persistidos conservan el formato que tenían al emitirse.

Conservar el tipo interno ADVANCE_PAYMENT_RECEIPT, sus identificadores, rutas, disparadores, estados financieros y recuperación idempotente. No solicitar otro pago ni otro documento para actualizar etiquetas. El PDF se presenta tal como lo entrega el backend; no reconstruirlo ni sobrescribirlo desde el frontend.
