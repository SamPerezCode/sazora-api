# Impresión remota: contrato 1

Implementado en el código del backend. Requiere aplicar **una vez** la migración
`src/database/migrations/083_create_remote_printing.sql` después de la 082 y desplegar
esta versión. Este trabajo no aplica migraciones ni despliega en producción.

## Alcance

- Varios negocios, sedes, agentes e impresoras. Cada agente pertenece a una sede.
- Cada destino tiene una impresora asignada. Muchas áreas y Caja pueden compartir
  la misma impresora. No hay límite de una sola impresora ni identificadores fijos.
- Un trabajo activo por impresora; impresoras distintas pueden ejecutar en paralelo.
  Las transacciones de coordinación se serializan por sede, no la impresión física.
- Un equipo/agente es el propietario operativo de cada impresora física. No registrar
  la misma impresora física con dos agentes ni mediante dos nombres de cola distintos:
  el backend no puede detectar que dos colas de Windows apuntan al mismo hardware.
- Precuentas y comprobantes usan **los bytes PDF emitidos**, sin regeneración. Las
  comandas existentes conservan su snapshot: su PDF se materializa una vez al crear
  el primer trabajo de ese registro/ancho y queda congelado para siguientes descargas.
- Sin recálculos comerciales, pagos, entregas ni cierres. Crear un trabajo no imprime
  por sí solo: el agente debe reclamarlo y ejecutar el protocolo.
- Sin cambios en pantallas, generadores de 58/80 mm ni archivos históricos.
- Transporte mediante consultas HTTP; no se requiere Socket.IO ni puertos de entrada
  en el equipo local. El agente inicia conexiones HTTPS salientes.

## Autenticación y permisos

Todas las rutas siguientes llevan el prefijo `/api`. Respuestas JSON:
`{"status":"success","data":{...}}`. Fechas UTC ISO, identificadores SQL como strings,
identificadores nuevos como UUID. Los bodies son estrictos: campos desconocidos dan 400.

Hay dos credenciales independientes:

1. Sesión personal existente: usada exclusivamente por Sazora Web/Postman para crear
   el código de emparejamiento, configurar destinos, crear trabajos y resolver papel.
2. Dispositivo: `Authorization: Bearer spagent_<secreto>`, exclusivamente en
   `/print-agent/*`. No usar JWT personal allí. Se devuelve una sola vez y se guarda
   como hash SHA-256 en el servidor; guardar el original con protección del sistema
   operativo en Electron (no localStorage, logs, repositorio ni archivo de configuración
   en claro). Usar HTTPS. Si se pierde la respuesta de alta, revocar el agente desde
   la configuración y crear otro código; no se recupera el secreto almacenado.

Permisos nuevos: `print.agents.manage`, `print.settings.manage`, `print.jobs.read`,
`print.jobs.create`, `print.jobs.reprint`, `print.jobs.confirm`.
La migración los asigna a ADMIN; CASHIER y KITCHEN reciben únicamente los cuatro
de trabajos. Además, crear/reimprimir requiere `orders.read` para precuentas y
comprobantes, o `kitchen.tickets.read` para comandas, y acceso a la sede.
Revisar las asignaciones si se utilizan roles personalizados.

El límite de alta es 20 intentos/IP por 10 minutos y proceso. Con varias réplicas,
añadir rate limiting compartido en el proxy antes de exponer el emparejamiento.

## 1. Emparejar

Con sesión de administrador:

```http
POST /api/print-agent-pairings
Content-Type: application/json

{"locationId":"1","name":"Equipo Caja Castellana"}
```

201, `data`: `{pairingId,enrollmentCode,expiresAt,expiresInSeconds:600}`.
Código aleatorio de 43 caracteres base64url, un solo uso, vence en 10 minutos.

En el agente, sin token personal:

```http
POST /api/print-agents/enroll
Content-Type: application/json

{
  "enrollmentCode":"<código recibido>",
  "installationId":"<UUID generado y persistido por esta instalación>",
  "name":"Caja Windows"
}
```

201, `data`: `{agentId,businessId,locationId,deviceCredential}`.
Una instalación no puede tener dos agentes activos. Para cambiar de sede o recuperar
credencial se revoca primero el anterior. Varias instalaciones sí pueden coexistir.

Revocación con sesión administrativa:
`POST /api/print-agents/:agentId/revoke`, body `{"locationId":"1"}`.
La credencial deja de autenticar. No puede retirar bytes ya enviados al spooler.
No migra ni reenvía trabajos a otro equipo automáticamente. Los estados activos se
resuelven manualmente; usar otro agente requiere nuevas asignaciones para nuevos
trabajos. La reasignación de trabajos históricos a otro agente queda fuera de esta versión.

## 2. Catálogo e impresoras

Con dispositivo: `GET /api/print-agent/context`, sin body/query.
`data`: `{contractVersion:1,agent,leaseSeconds:120,limits,destinations,printers,bindings}`.
Solo incluye su sede y sus impresoras/asignaciones. `limits.maxPdfBytes=10485760`,
`limits.copies=1`. `agent` no contiene hashes ni secretos.

Con usuario: `GET /api/print-configuration?locationId=1` devuelve
`{businessId,locationId,agents,printers,bindings,destinations}`.
El catálogo de áreas previo también continúa disponible:
`GET /api/preparation-areas?locationId=1&activeOnly=true` con sesión personal y sus
permisos actuales; el agente usa `/print-agent/context`.

Registrar una cola, con dispositivo. El agente genera y persiste su `printerId` UUID:

```http
PUT /api/print-agent/printers/<printerId>

{
  "name":"Caja y Barra",
  "localQueueName":"POS Printer 203DPI Series",
  "profile":{
    "profileId":"WINDOWS_PDF_VALIDATED_80",
    "physicalPaperWidthMm":80,
    "printableWidthMm":72,
    "dpi":203,
    "acceptedPdfWidthsMm":[80]
  },
  "isActive":true
}
```

200, `data.printer`: `{id,businessId,locationId,agentId,name,localQueueName,profile,isActive,activeJobId}`.
Repetir PUT actualiza su registro. Mientras tiene trabajo activo no se modifica;
con trabajos pendientes tampoco se cambia cola/perfil. No registrar repetidamente
una impresora nueva con UUID nuevo al reiniciar el agente.

**Importante para DIG-E200I:** el perfil anterior ilustra el contrato, no certifica
el controlador. Declarar `[80]` solo si el agente permite/probará ese PDF original.
El piloto experimental de 72 mm sigue separado: esta API acepta documentos emitidos
de 58/80 mm y NO los convierte a 72 mm. `acceptedPdfWidthsMm` puede registrar 72 como
capacidad local, pero no habilita crear trabajos con `paperWidth:72`. Si la impresora
solo está validada con 72, registrar `[72]`: los documentos 80 serán rechazados con
409 hasta definir una variante compatible explícita, sin sustituir originales.
No aplicar escalado, recorte ni compensación vertical silenciosamente.

También se pueden asignar destinos con sesión administrativa (alternativa al
endpoint de dispositivo explicado a continuación):

```http
PUT /api/print-destination-bindings

{"locationId":"1","destination":{"kind":"CUSTOMER_DOCUMENTS"},"printerId":"<printerId>"}
```

```http
PUT /api/print-destination-bindings

{"locationId":"1","destination":{"kind":"PREPARATION_AREA","preparationAreaId":"1"},"printerId":"<el mismo printerId>"}
```

200, `data.binding`: `{businessId,locationId,destinationKey,destination,printerId}`.
Cocina `preparationAreaId:"2"` puede apuntar a otra impresora. Caja no es un área;
su destino es `CUSTOMER_DOCUMENTS`. Si un área no tiene asignación, falla de forma
explícita y no se imprime en Caja por defecto.
`DELETE /api/print-destination-bindings`, body `{locationId,destination}`, elimina
una asignación. Cambiar asignación solo afecta trabajos futuros: cada trabajo
conserva su agente, impresora y configuración originales.

### Configuración desde el agente, sin sesión personal

Implementado en la actualización posterior a 083; **requiere desplegar esa
actualización, sin otra migración**. La credencial obtenida por emparejamiento
autoriza al dispositivo a configurar destinos dentro de su propia sede.

```http
PUT /api/print-agent/destination-bindings
Authorization: Bearer <deviceCredential>
Content-Type: application/json

{
  "destination":{"kind":"PREPARATION_AREA","preparationAreaId":"1"},
  "printerId":"<UUID de impresora propia>",
  "expectedPrinterId":null
}
```

`expectedPrinterId` es obligatorio: null si el destino está libre; UUID de la
asignación anterior si se cambia/quita. Obtenerlo de `/print-agent/context`.
Para Caja usar `destination:{"kind":"CUSTOMER_DOCUMENTS"}`. No se aceptan
`businessId`, `locationId`, `agentId` ni arrays: la sede procede exclusivamente de
la credencial. Cada solicitud cambia un destino de forma atómica.

Para desasignar, misma ruta/método:

```json
{
  "destination": { "kind": "PREPARATION_AREA", "preparationAreaId": "1" },
  "printerId": null,
  "expectedPrinterId": "<UUID actualmente asignado>"
}
```

Respuesta HTTP 200:

```json
{
  "status": "success",
  "data": {
    "changed": true,
    "businessId": "1",
    "locationId": "1",
    "destination": { "kind": "PREPARATION_AREA", "preparationAreaId": "1" },
    "printerId": null
  }
}
```

Al asignar, `printerId` contiene el UUID seleccionado. Repetir una operación que
ya tiene el resultado deseado devuelve `changed:false`, sin otro evento ni escritura
de configuración; esto permite recuperar una respuesta perdida con el mismo body.
No requiere `idempotencyKey`. No crea trabajos ni reenvía los existentes.

Se valida agente activo, sede activa, área activa y asociada a esa sede, propiedad
de impresora actual y de destino, y que la nueva impresora esté activa. Un destino
de otro agente no puede tomarse ni quitarse: debe resolverlo el administrador.
Varias áreas/Caja pueden compartir printerId; el destino sigue siendo único por sede.

Antes de una modificación real se comprueban tanto la impresora anterior como la
nueva. Se bloquea si cualquiera tiene `activeJobId` o trabajos QUEUED, RESERVED,
DISPATCH_AUTHORIZED u OUTCOME_UNKNOWN, incluso de otro destino que comparta esa
impresora. Una repetición sin cambios sí se admite durante esos trabajos.
El valor anterior se comprueba bajo el mismo bloqueo transaccional por sede que
usan creación de trabajos, reservas y configuración. Asignación y evento
`AGENT_DESTINATION_CONFIGURED` (agente, destino, impresora anterior/nueva) se guardan
en la misma transacción; si falla auditoría se revierte la configuración.

Errores con formato `{status:"error",code,message}`:

| HTTP    | Código                             | Acción                                                            |
| ------- | ---------------------------------- | ----------------------------------------------------------------- |
| 400     | VALIDATION_ERROR                   | Corregir body; incluye `errors:[{field,message}]`.                |
| 401     | PRINT_AGENT_CREDENTIAL_INVALID     | Credencial ausente, incorrecta o revocada; JWT personal no sirve. |
| 403/409 | PRINT_LOCATION_UNAVAILABLE         | Sede inactiva/no disponible.                                      |
| 404     | PRINT_PRINTER_NOT_FOUND            | UUID inexistente o impresora de otra sede/agente/negocio.         |
| 409     | PRINT_DESTINATION_UNAVAILABLE      | Área inexistente, inactiva o ajena a la sede.                     |
| 409     | PRINT_DESTINATION_OWNER_CONFLICT   | El destino pertenece a otro agente; intervención administrativa.  |
| 409     | PRINT_DESTINATION_BINDING_CONFLICT | Cambió respecto de expectedPrinterId; refrescar contexto.         |
| 409     | PRINT_PRINTER_UNAVAILABLE          | Nueva impresora inactiva.                                         |
| 409     | PRINT_PRINTER_BUSY                 | Hay trabajo activo o incierto.                                    |
| 409     | PRINT_PRINTER_PENDING_JOBS         | Hay trabajos pendientes en alguna impresora afectada.             |
| 500     | INTERNAL_SERVER_ERROR              | Consultar contexto antes de reintentar; se conserva atomicidad.   |

No hay toma forzada, transferencia de propiedad ni aplicación parcial de listas.
Para limpiar un destino de área inactiva se requiere la ruta administrativa; el
dispositivo solo modifica destinos activos, como establece su autorización.

## 3. Crear un trabajo desde Sazora

Primero emitir/consultar el documento con las rutas actuales. Luego usuario autorizado:

```http
POST /api/print-jobs

{
  "idempotencyKey":"<UUID generado una vez para esta acción>",
  "source":{"type":"PREBILL","orderId":"23","prebillId":"<UUID de la precuenta>"},
  "destination":{"kind":"CUSTOMER_DOCUMENTS"},
  "paperWidth":80
}
```

Comanda de Barra (ejemplo de registros existentes; consultar vigencia antes):

```json
{
  "idempotencyKey": "<otro UUID>",
  "source": {
    "type": "KITCHEN_TICKET_PRINT",
    "kitchenTicketId": "19",
    "kitchenTicketPrintId": "17"
  },
  "destination": { "kind": "PREPARATION_AREA", "preparationAreaId": "1" },
  "paperWidth": 80
}
```

Comprobante: source `{"type":"SALE_RECEIPT","saleId":"16","receiptId":"<UUID emitido>"}`
y destino `CUSTOMER_DOCUMENTS`. `saleId` es venta, no orden.
Negocio/sede se obtienen del documento y de la sesión, no de valores suministrados
por el cliente. Se valida relación documento/orden/área/sede y permisos.

201 `{created:true,job}` o 200 `{created:false,job}` al repetir la misma clave/body.
Una clave con otro body da 409. También se evita crear dos impresiones iniciales
del mismo documento/ancho usando UUID nuevos: recuperar el trabajo existente o
solicitar reimpresión explícita. Guardar `jobId` en el frontend y consultar antes
de reintentar tras timeout. El UUID de trabajo es independiente del documento.

Manifiesto exacto (valores ilustrativos; `source`/`destination` son uniones anteriores):

```json
{
  "contractVersion": 1,
  "jobId": "<UUID>",
  "businessId": "1",
  "locationId": "1",
  "agentId": "<UUID>",
  "printerId": "<UUID>",
  "destination": { "kind": "CUSTOMER_DOCUMENTS" },
  "source": { "type": "PREBILL", "orderId": "23", "prebillId": "<UUID>" },
  "document": {
    "artifactId": "<UUID>",
    "mediaType": "application/pdf",
    "pdfPageWidthMm": 80,
    "byteLength": 4200,
    "sha256": "<64 caracteres hex minúsculos>",
    "sourceSchemaVersion": 1,
    "sourceTemplateVersion": 4,
    "downloadPath": "/api/print-agent/jobs/<jobId>/document"
  },
  "execution": {
    "physicalPaperWidthMm": 80,
    "printableWidthMm": 72,
    "dpi": 203,
    "profileId": "WINDOWS_PDF_VALIDATED_80",
    "localQueueName": "POS Printer 203DPI Series",
    "copies": 1
  },
  "state": "QUEUED",
  "activeAttemptId": null,
  "originalJobId": null,
  "reason": null,
  "createdAt": "2026-12-09T15:00:00.000Z",
  "updatedAt": "2026-12-09T15:00:00.000Z",
  "physicallyConfirmedAt": null
}
```

`sourceSchemaVersion`/`sourceTemplateVersion` pueden ser null en registros antiguos.
No confundir ancho físico del rollo, ancho imprimible y ancho de página PDF.

## 4. Protocolo obligatorio del agente

1. Consultar contexto; verificar identidad de negocio/sede, colas y perfil local.
2. Generar `claimRequestId=crypto.randomUUID()` y
   `leaseToken=crypto.randomBytes(32).toString("base64url")` (43 caracteres).
   **Persistir ambos antes del POST**. No se devuelven secretos de reserva desde el servidor.
3. `POST /api/print-agent/jobs/claim`, body `{claimRequestId,leaseToken}`.
   200 `data:{job,lease:{attemptId,expiresAt}}` o `{job:null,lease:null}`.
   Si se pierde respuesta, repetir el mismo par, sin generar otra clave. Un claim
   vacío no se conserva como reserva: esperar antes de consultar de nuevo.
4. Guardar trabajo/intento. Descargar `job.document.downloadPath` con credencial del
   dispositivo; respuesta binaria PDF, `X-Content-SHA256`, `Content-Length`, no-store.
   Verificar tamaño y SHA-256 locales contra el manifiesto, guardar atómicamente y
   volver a leer/verificar archivo antes de comunicar recepción. Nunca ejecutar URLs
   arbitrarias recibidas; usar el origen HTTPS de Sazora y la ruta autorizada.
5. `PUT /api/print-agent/jobs/:jobId/receipt`:
   `{attemptId,leaseToken,sha256,persistedAt:"<ISO UTC>"}`.
   200 `{attemptId,receivedAt}`. Descarga o recepción no significan impresión.
6. Reserva 120 s. Durante descarga/proceso largo, renovar por ejemplo cada 30 s:
   `POST /api/print-agent/jobs/:jobId/renew`, body `{attemptId,leaseToken}`;
   200 `{attemptId,expiresAt}`. Si pierde reserva antes de iniciar, no lanzar auxiliar.
7. Antes de pedir autorización, grabar un estado durable de intención de envío,
   asegurando un único ejecutor local por `jobId/attemptId` y por impresora.
   `POST /api/print-agent/jobs/:jobId/attempts/:attemptId/start`, `{leaseToken}`.
   200 `{jobState:"DISPATCH_AUTHORIZED",attemptId,dispatchAuthorizedAt,replayed:false}`.
   **Solo una respuesta inequívoca de primera autorización permite lanzar una vez**,
   y solo con diario local sin evidencia/intención previa de ejecución duplicada.
   Repetición da `replayed:true`: NO es permiso para relanzar. Timeout, reinicio o
   diario ambiguo después de solicitar autorización requieren consulta y resolución,
   nunca volver a ejecutar el auxiliar por suposición. El hueco entre commit remoto
   y envío físico hace imposible prometer exactamente una impresión física.
8. Lanzar un solo auxiliar con argumentos estructurados, sin shell concatenado;
   cola y archivo locales validados. Conservar bloqueo de la impresora mientras haya
   ejecución o resultado incierto. Cola diferente puede trabajar simultáneamente.
9. Persistir resultado completo y su fecha **una vez**; enviarlo sin regenerar
   `reportedAt` en reintentos de comunicación:

```http
PUT /api/print-agent/jobs/:jobId/attempts/:attemptId/result

{
  "outcome":"EXECUTION_FINISHED",
  "auxiliary":{"status":"COMPLETED","exitCode":0},
  "spooler":{"status":"NOT_OBSERVED","jobId":null},
  "physical":{"status":"UNVERIFIED"},
  "error":null,
  "reportedAt":"2026-12-09T15:02:00.000Z"
}
```

200 `{job,replayed:false}`; repetir exactamente el body devuelve `replayed:true`.
Un body distinto para el mismo resultado da 409. Con código 0 no inventar aceptación
de spooler ni salida de papel. Si se observa spooler, `status:"ACCEPTED"` y su `jobId`
real (o null si no está disponible). El agente nunca declara `physical:"CONFIRMED"`.

Antes de solicitar `start`, un fallo probado sin lanzamiento puede reportarse como:

```json
{
  "outcome": "FAILED_BEFORE_SEND",
  "auxiliary": { "status": "NOT_STARTED", "exitCode": null },
  "spooler": { "status": "NOT_OBSERVED", "jobId": null },
  "physical": { "status": "UNVERIFIED" },
  "error": {
    "code": "LOCAL_FILE_UNAVAILABLE",
    "message": "El archivo no pudo prepararse"
  },
  "reportedAt": "2026-12-09T15:02:00.000Z"
}
```

Después de solicitar/obtener autorización, un fallo o duda se informa conservadoramente:

```json
{
  "outcome": "OUTCOME_UNKNOWN",
  "auxiliary": { "status": "UNKNOWN", "exitCode": null },
  "spooler": { "status": "NOT_OBSERVED", "jobId": null },
  "physical": { "status": "UNVERIFIED" },
  "error": {
    "code": "DISPATCH_UNCERTAIN",
    "message": "Se requiere verificar papel y cola"
  },
  "reportedAt": "2026-12-09T15:02:00.000Z"
}
```

10. `POST /api/print-agent/heartbeat`, `{}`: devuelve
    `{agentId,serverTime,leaseSeconds}` y reconcilia reservas vencidas. No renueva
    reservas individuales. Consultar trabajos cada 2–5 s con espera creciente y
    variación aleatoria ante desconexión; el servidor no hace long polling.
    Rechazo 401 revocado: detener sondeo y envíos nuevos, mostrar que necesita alta.

## 5. Estados y recuperación

| Estado               | Significado y acción                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| QUEUED               | Pendiente, sin envío autorizado.                                       |
| RESERVED             | Reserva exclusiva, todavía no puede imprimir.                          |
| DISPATCH_AUTHORIZED  | Puede haber comenzado el envío; no relanzar tras duda.                 |
| EXECUTION_FINISHED   | Auxiliar terminó con 0; papel sin verificar. Libera cola.              |
| PHYSICALLY_CONFIRMED | Persona verificó salida y detención de ejecución.                      |
| FAILED_BEFORE_SEND   | No comenzó el envío; requiere reintento explícito de usuario.          |
| OUTCOME_UNKNOWN      | Resultado incierto, mantiene bloqueo de impresora.                     |
| CANCELLED            | Cancelado antes de envío o persona confirmó no impreso tras detenerlo. |

Al consultar claim/heartbeat, reserva vencida sin autorización vuelve a QUEUED y
el intento anterior deja de poder empezar. Tras autorización pasa a OUTCOME_UNKNOWN
y no se reasigna. GET no ejecuta ni reconcilia escrituras. El resultado tardío se
acepta para el intento autorizado activo; si una persona ya resolvió, se registra
sin deshacer esa decisión ni liberar el bloqueo de otro trabajo.

Dispositivo: `GET /api/print-agent/jobs/:jobId` → `{job,attempts}`; cada intento tiene
`attemptId,claimRequestId,leaseExpiresAt,receivedAt,dispatchAuthorizedAt,result,closedAt`.
No expone `leaseToken` ni su hash. Si se perdió el secreto local no se recupera ni
se lanza impresión: se consulta y se resuelve manualmente.

Usuario: `GET /api/print-jobs?locationId=1&limit=50` → `{jobs}` (máximo 100),
`GET /api/print-jobs/:jobId` → `{job,attempts,events}`. Historial de autorizaciones,
resultados, decisiones de personas y reimpresiones; no es prueba automática de papel.

Acciones de usuario (sesión personal, nunca token del dispositivo):

| Método y ruta                                 | Body                                                            |
| --------------------------------------------- | --------------------------------------------------------------- |
| POST `/print-jobs/:id/cancel`                 | `{reason}`; solo QUEUED/RESERVED/FAILED_BEFORE_SEND             |
| POST `/print-jobs/:id/retry`                  | `{reason}`; solo FAILED_BEFORE_SEND, nueva reserva posterior    |
| POST `/print-jobs/:id/physical-confirmations` | `{confirmed:true,method:"MANUAL",executionStopped:true,notes}`  |
| POST `/print-jobs/:id/resolve`                | `{decision:"CONFIRM_NOT_PRINTED",executionStopped:true,reason}` |
| POST `/print-jobs/:id/reprints`               | `{idempotencyKey:"<UUID>",reason}`                              |

Verificar papel y detener/conciliar auxiliar **y spooler** antes de afirmar
`executionStopped:true`. El servidor registra la declaración; no puede detener
remotamente la cola de Windows. Confirmación física admite EXECUTION_FINISHED,
DISPATCH_AUTHORIZED y OUTCOME_UNKNOWN. Resolución de no impreso admite esos mismos
estados y termina en CANCELLED. Confirmar papel es idempotente.

Reimpresión crea otro trabajo y otro historial, con `originalJobId`, mismo artefacto
y bytes; solo desde EXECUTION_FINISHED/PHYSICALLY_CONFIRMED/CANCELLED. No altera el
PDF para agregar una leyenda nueva, ni crea otro registro documental de comanda.
La UI del agente debe identificarlo como copia. Crear una nueva versión documental
de comanda con su leyenda usa los endpoints documentales existentes.
Si cola/perfil cambiaron desde el trabajo original, se rechaza la copia; restaurar
el perfil o diseñar explícitamente una nueva ruta, sin convertir PDF históricos.

## 6. Errores

Formato de AppError: `{status:"error",code,message}`. Validación: HTTP 400,
`{status:"error",code:"VALIDATION_ERROR",message,errors:[{field,message}]}`.
Los errores inesperados siguen siendo 500 `INTERNAL_SERVER_ERROR` con log.

| HTTP | Códigos representativos                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 401  | PRINT_AGENT_CREDENTIAL_INVALID, PAIRING_INVALID                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 403  | FORBIDDEN, LOCATION_ACCESS_DENIED, PRINT_LOCATION_UNAVAILABLE (agente)                                                                                                                                                                                                                                                                                                                                                                                                               |
| 404  | PRINT_JOB_NOT_FOUND, PRINT_SOURCE_NOT_FOUND, PRINT_ARTIFACT_NOT_FOUND                                                                                                                                                                                                                                                                                                                                                                                                                |
| 409  | PAIRING_ALREADY_USED, PRINT_INSTALLATION_ALREADY_ENROLLED, PRINT_DESTINATION_UNAVAILABLE, PRINT_DESTINATION_UNASSIGNED, PRINT_PRINTER_OWNER_CONFLICT, PRINT_PRINTER_BUSY, PRINT_PRINTER_PENDING_JOBS, PRINT_PRINTER_UNAVAILABLE, PRINT_PROFILE_MISMATCH, PRINT_SOURCE_RELATION_INVALID, PRINT_JOB_KEY_CONFLICT, PRINT_JOB_REPRINT_REQUIRED, PRINT_JOB_LEASE_INVALID, PRINT_JOB_STATE_CONFLICT, PRINT_DOCUMENT_NOT_PERSISTED, PRINT_DOCUMENT_HASH_MISMATCH, PRINT_JOB_RESULT_CONFLICT |
| 410  | PAIRING_EXPIRED                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 429  | PRINT_PAIRING_RATE_LIMITED                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 500  | PRINT_ARTIFACT_INTEGRITY_ERROR, o error inesperado del servidor                                                                                                                                                                                                                                                                                                                                                                                                                      |

409 exige consultar y resolver el conflicto, no imprimir ni crear otra clave en
bucle. 500/timeout después de `/start` no prueba rollback ni ausencia de envío.

## 7. Despliegue y prueba

1. Revisar y aplicar 083 una vez con cuenta de migraciones en la base correcta.
   No repetir si existen sus tablas/registro; no borrar datos para volver a aplicarla.
   MySQL DDL hace commits implícitos: si falla a mitad, inspeccionar lo creado antes
   de continuar. Cuenta de aplicación requiere permisos sobre las tablas nuevas.
2. Desplegar backend; confirmar permisos y acceso a sede del usuario piloto.
3. Emparejar desde Postman/Web, introducir código en agente y guardar credencial.
4. Registrar impresoras y asignar Caja/Barra/Cocina según hardware real.
5. Crear un trabajo de precuenta existente y otro de comanda de Barra con IDs reales.
6. Ejecutar recepción → autorización → auxiliar → resultado y verificación manual.
   Comparar SHA local/servidor. No cambiar perfiles para forzar aceptación de un
   formato que aún no está físicamente validado.
7. Probar dos impresoras, destinos compartidos, reconexión, timeout de autorización,
   falta de papel y revocación antes de habilitar impresión automática en ventas.

Pruebas locales: `npm run typecheck`, `npm run lint`, `npm run build`,
`npm run test:printing`. El test levanta su propio mysqld temporal aislado con fixtures,
aplica 083 allí y prueba HTTP, SQL real, concurrencia y rollback. No lee `.env` ni
usa el túnel de producción. Requiere MySQL Server instalado; opcional
`PRINTING_TEST_MYSQLD` solo apunta al ejecutable mysqld. No introducir URL remota.

Pendientes de otros repositorios: conexión y diario durable del agente, UI de
emparejamiento/configuración/estado, botón de impresión de Sazora Web y validación
física de cada perfil/controlador. ESC/POS y variante remota 72 mm no se implementan
en este cambio. Los endpoints permiten empezar esa integración sin token personal
persistido en el agente.
