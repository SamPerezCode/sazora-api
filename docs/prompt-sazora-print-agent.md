Integra el piloto Windows existente de sazora-print-agent con el backend de Sazora.
Lee primero `docs/impresion-remota.md` del backend: es el contrato implementado,
no inventes endpoints. La migración 083 y el despliegue deben estar aplicados para
probar contra el servidor; confirma disponibilidad con el usuario antes de atribuir
un 404 al agente. No apliques migraciones desde Electron.

Conserva Electron + Node.js + TypeScript, impresión PDF actual, historial persistente
y bloqueo por impresora. Trabaja por etapas con pruebas pequeñas. No cambies los
PDF originales, cálculos comerciales, generadores, frontend ni base de producción.

1. Añade configuración de origen HTTPS de Sazora y emparejamiento mediante código.
   Administrador crea POST /api/print-agent-pairings con {locationId,name} fuera del
   agente. Electron usa POST /api/print-agents/enroll con
   {enrollmentCode,installationId,name}. Persiste installationId UUID y protege
   deviceCredential con almacenamiento seguro del sistema. No almacenes JWT personal.
   Si se pierde respuesta de alta, gestionar revocación y nuevo código: el secreto
   no se recupera. 401 de dispositivo obliga detener envíos y pedir nuevo alta.

2. GET /api/print-agent/context con Authorization: Bearer <deviceCredential>.
   Usa negocio/sede/catálogo autorizado del servidor, sin valores fijos. Piloto actual:
   negocio 1, sede 1; área 1 Barra Castellana, área 2 Cocina F11. Caja es destino
   CUSTOMER_DOCUMENTS. No acceder a planta/sede 2 por asociación de Barra.

3. Registra varias impresoras mediante PUT /api/print-agent/printers/:printerId.
   Persistir UUID estable por cola y enviar nombre, localQueueName, profile, isActive.
   El agente puede asignar/desasignar sus destinos con su credencial mediante
   PUT /api/print-agent/destination-bindings. Body estricto:
   {destination,printerId,expectedPrinterId}. Para asignar desde vacío usar
   expectedPrinterId:null; para cambiar o quitar, enviar el printerId anterior.
   printerId:null desasigna. No enviar businessId/locationId. Obtén el valor anterior
   de GET /api/print-agent/context. La ruta administrativa previa sigue disponible.
   200 data:{changed,businessId,locationId,destination,printerId}; changed:false
   indica repetición sin cambios. Con 409 refrescar contexto, no sobrescribir.
   PRINT_DESTINATION_OWNER_CONFLICT requiere intervención administrativa: no se
   puede tomar ni quitar un destino de otro agente. PRINT_PRINTER_BUSY o
   PRINT_PRINTER_PENDING_JOBS requieren resolver los trabajos antes de cambiar.
   Guardar configuración nunca crea ni reenvía impresiones. Esta ruta requiere
   desplegar la actualización posterior a 083; no requiere otra migración.
   Caja y Barra pueden apuntar al MISMO printerId: un bloqueo por impresora física,
   no un bloqueo distinto por área. Cocina puede usar otra impresora simultáneamente.
   No registrar el mismo hardware con dos agentes o nombres de cola alternos. Sin
   asignación no imprimir en una cola por defecto. No reasignar trabajos pendientes.

4. Respeta physicalPaperWidthMm, printableWidthMm y pdfPageWidthMm como medidas
   distintas. El contrato remoto actual conserva documentos de 58/80 mm. El piloto
   DIG-E200I de 72 mm sigue experimental y separado: no transformar a 72 ni compensar
   escala en silencio. Registrar acceptedPdfWidthsMm según validación real; [72] no
   permite imprimir remotamente un PDF original de 80 y debe producir conflicto
   explícito. No declarar [80] como validado si solo se probó la muestra de 72.

5. Implementa sondeo con espera progresiva y variación aleatoria. Antes de claim,
   genera/persiste claimRequestId UUID y leaseToken de 32 bytes base64url (43 chars).
   POST /api/print-agent/jobs/claim con ambos. Reintento de red usa el mismo par.
   Devuelve {job,lease:{attemptId,expiresAt}} o ambos null. El servidor NO devuelve
   el leaseToken: lo creó el agente. Reserva de 120 s; renovar cada 30 s con
   POST /api/print-agent/jobs/:jobId/renew {attemptId,leaseToken}.

6. Descarga job.document.downloadPath con credencial de dispositivo y origen
   autorizado. Valida byteLength y SHA-256; guarda atómicamente en disco y verifica
   lectura. PUT /api/print-agent/jobs/:jobId/receipt con
   {attemptId,leaseToken,sha256,persistedAt}. No imprimir por descargar o recibir.

7. Diario durable y exclusión local por trabajo/intento e impresora antes de
   POST /api/print-agent/jobs/:jobId/attempts/:attemptId/start {leaseToken}.
   Solo primera autorización inequívoca, replayed:false, permite un lanzamiento.
   Timeout, reinicio o replayed:true NO permiten relanzar. Consulta GET
   /api/print-agent/jobs/:jobId y concilia diario. Si no puedes probar qué ocurrió,
   OUTCOME_UNKNOWN y revisión manual. No prometer exactamente una impresión física.

8. Reporta con PUT /api/print-agent/jobs/:jobId/attempts/:attemptId/result siguiendo
   el JSON exacto de la guía. Persiste body completo con reportedAt fijo para
   retransmitirlo idéntico. Exit 0 = EXECUTION_FINISHED, physical UNVERIFIED;
   no inventar spooler ACCEPTED. FAILED_BEFORE_SEND solo si no hubo autorización
   ni lanzamiento. Cualquier duda tras autorización es OUTCOME_UNKNOWN, sin reenvío
   automático y conservando bloqueo de impresora.

9. POST /api/print-agent/heartbeat {} reconcilia vencimientos, no renueva reservas.
   Reservado vencido antes de autorización puede volver a cola; autorizado vencido
   queda incierto. Si cambia estado o pierde lease antes de iniciar, no imprimir.
   Una persona debe verificar papel y detener/conciliar auxiliar y spooler antes de
   confirmar o resolver. Esas acciones y reimpresiones se autorizan con sesión de
   usuario en Sazora, no con JWT almacenado en Electron.

10. Mantén separados historial documental y ejecución física. Reimpresión física
    tiene jobId nuevo, originalJobId y razón, pero PDF idéntico. No agregar leyendas
    modificando archivo, no recrear documento ni cobrar otra vez. El backend conserva
    snapshot de cola/perfil; cambios incompatibles requieren resolución explícita.

Implementa y valida por etapas: alta/contexto; registro de colas/asignaciones;
un documento de precuenta; una comanda de Barra; impresora compartida y dos colas;
recuperación tras reinicio y red. Usa simulación de fallos antes de pruebas físicas.
No generes ventas, pagos ni entregas de producción para probar impresoras.

Entrega al finalizar: archivos cambiados, pruebas, qué pasos requieren el backend
desplegado, y una guía breve para ejecutar el ejemplo desde Sazora/Postman. No
marques impresión física confirmada porque terminó el proceso auxiliar.
