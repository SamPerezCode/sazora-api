# Buscar órdenes por productos

En Mesas y pedidos → Historial de órdenes, **Productos** permite buscar y seleccionar hasta 50 productos del historial de la sede. Cada selección se muestra como una etiqueta que puede quitarse; **Limpiar productos** recupera el historial sin este filtro.

Una orden coincide si contiene **cualquiera** de los productos seleccionados. El filtro se combina con estado, modalidad, mesa, fechas y búsqueda, y reinicia la paginación. Los contadores y el importe corresponden a las órdenes completas filtradas, no únicamente al precio del producto seleccionado.

La consulta SQL usa EXISTS antes de contar y paginar. Una orden con varias líneas coincidentes aparece una sola vez. En órdenes vigentes/cerradas se consideran líneas ACTIVE; en órdenes CANCELLED se conserva la búsqueda de sus líneas canceladas. El catálogo histórico incluye productos inactivos u ocultos y se limita al negocio y la sede autorizados.

API: GET `/orders/history-products?locationId=...`, permiso `orders.read`. GET `/orders` admite `productIds=65,66`; la consulta valida identificadores y limita la selección. El cliente propaga esos identificadores a todas las páginas/estados y cancela solicitudes anteriores al cambiar la selección.

No hay migración ni modificación de ventas. Validación con MySQL aislado y pruebas del buscador, selección múltiple, limpieza, errores y respuestas fuera de orden.
