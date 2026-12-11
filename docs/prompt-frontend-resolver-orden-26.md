Corrige la selección de ancho e implementa una resolución explícita de la intención
local bloqueada, aprovechando los servicios y estados que ya existen. No ejecutes
ninguna impresión física hasta recibir autorización expresa del usuario.

Hechos comprobados en backend para negocio 1, sede 1:

- kitchenAutoPrintEnabled:true; saleReceiptAutoPrintEnabled:true.
- kitchenPaperWidth:80; saleReceiptPaperWidth:80.
- Solo se cambió kitchenPaperWidth de 58 a 80, con auditoría.
- Orden 26, kitchenTicketId:"22", kitchenTicketPrintId:"21", área "1".
- Registro INITIAL, versión 1 y versión actual 1, modo persistido PRINT_ONLY.
- No hay trabajos asociados al registro 21 en ningún ancho en la comprobación realizada.
- Barra apunta a 444580ee-0da7-445b-b200-e3a484381ee5; impresora activa, perfil físico
  80 mm y acceptedPdfWidthsMm:[80]. No cambies perfil ni cola del agente.
- Snapshot documental intacto; no se creó trabajo, orden, venta ni pago.

1. Configuración y vista previa

Lee GET /api/print-trigger-settings?locationId=1 con la sesión personal. Usa
data.settings.kitchenPaperWidth como ancho inicial para FUTURAS comandas y como
selección inicial de la vista previa de esta sede. Ahora debe mostrar 80 mm.
No fijes 80 globalmente para todas las sedes ni uses ancho de recibos para comandas.
Invalida la caché de preferencias de la sede al actualizar y evita valores obsoletos.
Si falla la consulta no asumas silenciosamente 58: informa que falta configuración.

Vista previa del registro existente:
GET /api/kitchen-tickets/22/prints/21/pdf?paperWidth=80
Descarga: misma ruta con &download=1.
Estos GET no crean trabajos ni autorizan imprimir. El PDF de 80 se renderiza desde
el MISMO snapshot; no conviertas, escales ni sobrescribas un PDF anterior de 58.
Actualizar selector/configuración, abrir o descargar vista previa no debe llamar
POST /print-triggers. Tampoco debe hacerlo un useEffect al cambiar configuración.

2. Resolución explícita de la intención bloqueada

Encuentra únicamente la intención local de negocio 1/sede 1, orden 26, ticket 22,
registro documental 21, ancho 58, resultado BLOCKED/PRINT_PROFILE_MISMATCH/job:null.
Conserva su ID, body, ancho 58, requestKey si existe, timestamps y error original.
Nunca cambies su body o paperWidth a 80 para presentarlo como el mismo reintento.

Ofrece una acción humana: “Resolver ancho: preparar solicitud de 80 mm”. Explica:
“El papel y el perfil admiten 80 mm. La solicitud anterior de 58 mm no creó trabajo”.
Al aceptar, añade una resolución local con motivo, fecha y relación a una nueva
intención de 80. Reutiliza estados equivalentes existentes; si faltan, añade estados
LOCALES explícitos para intención sustituida y espera de autorización física. No
envíes nombres de estados nuevos al backend ni finjas un job CANCELLED inexistente.

La nueva intención conserva source y documento, tiene identidad local propia y
referencia al intento anterior. El motivo debe indicar la corrección consciente
58→80 según papel/perfil confirmado. No es reimpresión: la solicitud anterior no
produjo trabajo. No llames /print-jobs/:id/cancel/resolve porque no existe jobId.
No llames /orders/26/confirm ni POST /kitchen-tickets/22/prints o /reprint.

3. Autorización antes de enviar

Deja la nueva intención preparada, sin envío automático ni recuperación automática
que la ejecute. Muestra claramente: “El agente automático está activo; al encolar,
la impresora puede imprimir inmediatamente. ¿Autorizas esta prueba física?”.
Solo una autorización expresa posterior permite POST. La aceptación de corregir
la intención o abrir vista previa NO equivale a autorizar impresión.

Si aparece evidencia de cualquier trabajo asociado al registro 21, no crees otra
impresión inicial: consulta GET /api/print-jobs/:jobId y presenta su estado. La
comprobación del caso fue exhaustiva en backend; un listado parcial de los últimos
trabajos no demuestra ausencia. Ante duda o nuevo conflicto, solicita comprobación
y detén el envío; no inventes endpoints de búsqueda por documento.

Tras autorización, enviar UNA solicitud con la sesión personal:
POST /api/print-triggers
{
"trigger":"KITCHEN_DOCUMENT",
"source":{"type":"KITCHEN_TICKET_PRINT","kitchenTicketId":"22","kitchenTicketPrintId":"21"},
"paperWidth":80
}

No enviar idempotencyKey: el backend deriva requestKey del documento y ancho. La
identidad de 80 difiere legítimamente de 58. Conserva el nuevo body y requestKey
para conciliar timeout, sin generar otro documento, ancho o copia.
EXISTING significa recuperar el trabajo, no volver a imprimirlo; leer job.state.
BLOCKED se muestra sin reintento en bucle. OUTCOME_UNKNOWN exige revisión y nunca
reenvío automático. No repitas ninguna operación comercial para reparar impresión.

4. Verificación

Prueba primero con API simulada: configuración 80, vista previa 80, cero POST al
montar/descargar/cambiar preferencia; intención 58 intacta con resolución y motivo;
nueva intención ligada y detenida esperando autorización; un solo POST después de
autorizar, recuperación del mismo trabajo ante respuesta perdida. No alteres otras
intenciones ni reproceses historial. Devuelve archivos cambiados y pruebas; no
ejecutes todavía la prueba física de producción.
