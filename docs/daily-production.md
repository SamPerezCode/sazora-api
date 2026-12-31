# Producción diaria

Acceso: **Inventario → Producción diaria**, `/inventario/produccion-diaria`.

Este control registra cantidades de productos del catálogo sin requerir recetas ni ingredientes. Es independiente del kardex, las compras, el inventario valorizado y las ventas. No genera movimientos de existencias ni modifica los reportes de ventas. No se deducen ventas a partir de los conteos inicial/final, que podrían incluir mermas o traslados.

- Registrar varios productos para una fecha y ubicación.
- Elegir cada producto con buscador por nombre o categoría.
- Registrar unidades o un paquete con nombre y contenido; las presentaciones nuevas quedan disponibles para ese producto.
- Informar opcionalmente el conteo inicial, final y notas. Vacío y cero son distintos.
- Cada producto tiene un total por ubicación y día. **Editar total** reemplaza ese total, no añade otra tanda. Los cambios conservan auditoría y requieren la versión actual.
- Consultar hoy, semana, mes, año o fechas personalizadas, filtrar producto/ubicación y agrupar por día, semana (lunes), mes o año.
- Descargar Excel con resumen, detalle completo (todas las páginas), totales por producto y por período. Los conteos iniciales/finales no se suman entre días.

## Persistencia y acceso

Migración aditiva `092_daily_production.sql`: registros, presentaciones, auditoría y recibos de guardado idempotentes. No reescribe tablas previas. Fechas de producción tipo DATE; la interfaz usa America/Bogota para el día actual.

Lectura, catálogo y Excel requieren `production.reports.read`. Guardar requiere `production.quick.create`. Los roles ADMIN y PRODUCTION ya tienen esos permisos. Todas las operaciones comprueban negocio y ubicación; sin una ubicación seleccionada, los usuarios limitados reciben solo sus ubicaciones autorizadas.

POST `/daily-production` guarda atómicamente hasta 100 productos. Una clave UUID identifica cada intención. Reintentar el mismo contenido devuelve el recibo guardado; reutilizar la clave con otros datos falla. La combinación negocio/ubicación/fecha/producto es única, y una versión desactualizada falla sin sobrescribir cambios ajenos. Los fallos ambiguos mantienen la misma intención en el formulario para reintentar. Tras cerrar/refrescar, revisar el listado antes de volver a registrar; el índice único impide un segundo registro.

Cantidades enteras; cada presentación contiene entre 2 y 1.000.000 de unidades y cada conteo convertido admite hasta 1.000.000.000. La conversión guardada es histórica y no cambia si se crean otras presentaciones. El Excel admite hasta 50.000 registros; devuelve un error explícito al superar ese límite.

## Validación

`node --test tests/daily-production.integration.test.cjs` usa MySQL desechable: conversión, nulos/cero, edición, concurrencia de versión, idempotencia, atomicidad, permisos, separación entre negocios, períodos y exportación sin paginación. `tests/daily-production.test.tsx` verifica el formulario, buscador, paquetes, reintentos, permisos, navegación y fechas de Bogotá. Las capturas de escritorio/tablet/móvil usan componentes reales con datos ficticios; no se registran producciones de prueba en el negocio.
