Diseña y adapta la pantalla «Gestión de inventario» de Sazora a los cambios siguientes. Conserva la estética actual: fondo claro, tarjetas blancas, texto azul oscuro, bordes suaves y acciones principales naranjas. Mantén navegación, permisos y funciones existentes. Debe funcionar en escritorio, tablet y móvil.

Necesitamos ver una aproximación del dinero representado en TODO el inventario actual: materias primas, productos en proceso, terminados, reventa y equipos. También necesitamos incluir gas, luz y otros costos por lote de producción.

## Resumen de inventario

- Tarjeta principal destacada: **Valor total de inventario y equipos**.
- Debajo, descripción breve: «Existencias actuales + valor de adquisición de equipos activos». Mostrar badge «Valor registrado aproximado» y fecha de actualización.
- Desglose visible: **Existencias**, **Maquinaria y equipos** y **Equipos activos**.
- Conservar las tarjetas actuales de artículos activos, agotados, bajo mínimo, sin valorar, movimientos, compras y costo de producción del período. Renombrar la anterior tarjeta monetaria a «Valor de existencias» para que el usuario entienda la diferencia con el total destacado.
- Agregar «Equipos sin valorar» cuando haya costos desconocidos. Mostrar cero real como $0; distinguirlo de carga, error y dato desconocido.
- Si faltan costos: mostrar el valor conocido acompañado de «Valoración incompleta» y «Faltan costos de X artículos/ubicaciones y Y equipos». No presentar esa cifra como total completo. Permitir abrir existencias sin valorar o equipos para completar datos, respetando permisos.
- Comparación por ubicación con columnas: ubicación, valor de existencias, valor de equipos, total conocido/completo y aviso de datos faltantes. Incluir plantas que solo tengan equipos.
- Desglose por tipo de existencia y por categoría de equipo, con importes comparables. No sumar unidades incompatibles como kg y unidades.
- Mantener selector global de ubicación. Mantener filtros Desde/Hasta con la aclaración: «El período filtra compras, producción y actividad. El valor de existencias y equipos corresponde al estado actual».
- No sumar compras del período ni costos de producción nuevamente al total. Ese valor ya está representado en las existencias actuales. No llamarlo utilidad ni dinero gastado históricamente.

Datos del backend: GET `/api/inventory-reports/summary?locationId=ID`. Los clientes existentes conservan data.summary y data.byLocation. El nuevo bloque es data.investment:

```
stockValue / knownStockValue
equipmentAcquisitionValue / knownEquipmentAcquisitionValue
totalRecordedValue / knownRecordedValue
isComplete
unvaluedStockCount / unvaluedAssetCount / activeAssetCount
byItemType: [{category,itemCount,value,knownValue,unvaluedCount}]
byAssetCategory: [{category,itemCount,value,knownValue,unvaluedCount}]
byLocation: [{location:{id,code,name},...valores y contadores anteriores}]
```

Con isComplete=true mostrar totalRecordedValue. Si es false, mostrar knownRecordedValue como «Valor conocido», sin convertir null a cero. Los importes vienen como cadenas decimales; usar el formateador monetario actual del negocio. Categorías sin datos pueden no estar presentes.

## Nueva pestaña «Maquinaria y equipos»

Agregar junto a Existencias, manteniendo Compras, Movimientos, Producción, Kardex y Auditoría.

- Cabecera con «Registrar equipo», cantidad de equipos activos y valor de adquisición conocido.
- Filtros: ubicación, categoría, estado y búsqueda por nombre, código o serie.
- Tabla: código/nombre, categoría, ubicación, estado, fecha de adquisición, valor de adquisición y acciones.
- Categorías: Hornos, Maquinaria, Muebles, Herramientas y Otros.
- Estados: Operativo, En mantenimiento y Dado de baja.
- Un registro representa un equipo identificable: Horno 01 y Horno 02 son registros diferentes. No ofrecer cantidades ni descontarlo como insumo de recetas.
- Modal de alta/edición: nombre, código único, categoría, ubicación, fecha y valor de adquisición; marca, modelo, serie y notas opcionales.
- Permitir valor desconocido explícito: vacío/desconocido se envía null; cero confirmado se envía "0.00". Mostrar «Sin valorar» cuando corresponde.
- Detalle con historial de cambios. Acciones de traslado y baja; la baja exige motivo y confirmación, conserva el registro y lo excluye del valor activo. No mostrar eliminación definitiva.
- Traslado conserva el mismo equipo y costo; cambia ubicación. No simular compras ni movimientos de materia prima.
- Respetar permisos: inventory.assets.read para lectura e inventory.assets.manage para cambios. Ocultar acciones no autorizadas. El selector solo ofrece ubicaciones de inventario accesibles.

Contratos implementados:

- GET /api/inventory-assets: filtros locationId, category, status, search, page y pageSize; respuesta data.assets y data.pagination.
- GET /api/inventory-assets/:assetId: data.asset y data.events.
- POST /api/inventory-assets: alta; data.created y data.asset. Generar y conservar idempotencyKey UUID antes de enviar; repetir clave/cuerpo recupera el registro, no crear otro después de un timeout.
- PUT /api/inventory-assets/:assetId: edición completa, con version actual y sin idempotencyKey. Enviar todos los campos a conservar. Conflicto 409: recargar, sin sobrescribir el cambio de otro usuario.

Campos de alta: idempotencyKey, locationId, code, name, category, status, acquisitionDate, acquisitionCost, brand, model, serialNumber, notes y retirementReason. Opcionales pueden ser null. Fecha YYYY-MM-DD. Importe cadena con hasta 2 decimales.
Categorías internas: OVEN, MACHINERY, FURNITURE, TOOL, OTHER. Estados internos: OPERATIONAL, MAINTENANCE, RETIRED. Baja: status RETIRED y retirementReason obligatorio. El registro devuelto agrega id, businessId, version, createdAt y updatedAt.

## «Otros costos de producción»

En «Registrar producción rápida», añadir una sección después de Insumos y antes de Productos obtenidos:

- Título «Otros costos de producción» y botón «Agregar costo».
- Cada fila: concepto, valor total del lote, tipo Real/Estimado, nota opcional y eliminar fila.
- Sugerir ejemplos Gas, Energía eléctrica, Agua, Mano de obra y Otros, permitiendo texto libre.
- Ayuda breve: «Agrega solo el costo correspondiente a este lote. Registrar el costo no registra un pago en caja».
- Mostrar resumen: Costo de insumos, Otros costos, Costo total y Costo por unidad para un único resultado. Para varios resultados, mostrar el reparto por producto con los porcentajes existentes, que deben sumar 100 %.
- Identificar costos estimados con un badge discreto. No llamarlos mediciones exactas.
- Si no existe una estimación confiable de insumos antes de guardar, mostrar «Se calcula al registrar»; no inventar importes usando precio de venta.
- Incorporar la misma sección en órdenes con receta: editar en borrador y revisar/ajustar al completar. Leer solo después de completar. Cambiar tamaño del lote no debe multiplicar esos importes silenciosamente.

Los POST de producción rápida, alta/edición de orden y finalización aceptan el nuevo array:

```json
{
  "additionalCosts": [
    {
      "concept": "Gas",
      "amount": "8000.00",
      "costType": "ACTUAL",
      "notes": null
    },
    {
      "concept": "Energía eléctrica",
      "amount": "5000.00",
      "costType": "ESTIMATED",
      "notes": "Estimado del lote"
    }
  ]
}
```

Importes positivos, máximo dos decimales; hasta 50 filas. Un importe es del lote entero, no por unidad. Mantener cuerpos existentes de insumos, resultados, receta, ubicación y version.

Rutas existentes ampliadas: POST /api/production; POST y PUT /api/production-orders[/:id]; POST /api/production-orders/:id/complete. En edición/finalización, omitir additionalCosts conserva lo guardado; [] lo elimina. No enviar [] accidentalmente al cargar un formulario.

El detalle devuelve additionalCosts y costSummary:{materialCost,additionalCost,estimatedAdditionalCost,totalCost,hasEstimatedCosts}. Para producción rápida viene dentro de data.production; para órdenes dentro de data.productionOrder. Consultar el detalle para mostrar el desglose final. Antes de completar y en documentos históricos sin desglose puede ser null; no interpretarlo como costo cero.

## Resultado esperado

Entregar diseño e implementación visual integrada con el estilo actual, incluyendo estados de carga, vacío, error, valoración incompleta y permisos. Usar datos ficticios coherentes para mostrar el diseño. Si se conectan APIs, utilizar el cliente autenticado existente y estos contratos; no inventar rutas ni modificar pagos, ventas o impresión. No registrar equipos, producciones ni gastos reales durante las pruebas.
