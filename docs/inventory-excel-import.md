# Importar artículos de inventario desde Excel

En Inventario > Existencias > Nuevo artículo está la opción **Importar varios artículos desde Excel**. Descarga la plantilla, llena la hoja Articulos, selecciona una ubicación y revisa el archivo antes de confirmar. La opción requiere `inventory.items.manage` e `inventory.purchases.create`.

La importación crea artículos nuevos, una presentación por artículo y sus saldos iniciales. No modifica artículos existentes ni crea productos de venta. Para recibir mercancía adicional de un artículo existente, usar Compras.

## Formato

Conservar los encabezados de la primera fila: SKU, Nombre, Tipo, Unidad base, Presentación, Contenido por presentación, Cantidad de presentaciones, Costo total, Stock mínimo, Referencia. Las columnas calculadas y las hojas Instrucciones/Ejemplos no se importan.

- Los tipos y unidades admiten las etiquetas en español de la plantilla.
- SKU es obligatorio y único dentro del negocio. Se rechazan duplicados dentro del archivo o en la base de datos.
- El contenido se expresa en la unidad base. Tres bolsas de 500 g son contenido 500, cantidad de presentaciones 3 y existencia calculada 1500 g.
- Costo total es el importe de toda la fila. El servidor divide ese total entre la existencia calculada. No requiere introducir un costo por gramo o kilogramo.
- Cantidad cero requiere costo cero. Con existencia positiva el costo debe ser positivo. La presentación se crea también cuando la existencia es cero.
- Las cantidades tienen hasta 3 decimales y el contenido/costo hasta 6. No usar separadores de miles, fórmulas ni vínculos en las columnas de entrada.
- El total monetario se conserva exactamente; el costo por unidad se redondea a 6 decimales.

## API

Todos los endpoints requieren autenticación; las ubicaciones se comprueban con el negocio y el acceso asignado.

| Método y ruta                              | Uso                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/api/inventory-items/import/template` | Descarga la plantilla; requiere administrar artículos.                                                                                 |
| POST `/api/inventory-items/import/preview` | Multipart `file` y `locationId`. Devuelve `fileHash`, filas calculadas, errores por fila y `valid`. No escribe datos.                  |
| POST `/api/inventory-items/import`         | Mismo archivo y ubicación, `expectedHash` de la revisión e `idempotencyKey` UUID. Revalida y crea el lote completo en una transacción. |

Confirmar requiere ambos permisos. Si falla una fila o una escritura, se revierte todo el lote. El mismo UUID, archivo, ubicación y usuario devuelve el resultado previo, sin duplicar artículos ni movimientos. Otro contenido con el mismo UUID produce conflicto. Se vuelve a comprobar el SKU al confirmar para cubrir cambios posteriores a la revisión.

Límites: .xlsx, 2 MB, 500 filas, archivo expandido declarado de hasta 20 MB. Se rechazan macros, vínculos externos, XML con DTD y tipos de celda que no sean valores de texto/número en los datos de entrada. La lectura admite XML de SpreadsheetML con prefijos y rutas internas absolutas; la normalización ocurre solo en memoria, sin alterar el archivo del usuario.

La plantilla está versionada en `assets/inventory-import-template.xlsx` y se copia en la imagen Docker. Sus ejemplos están en una hoja separada para no cargar insumos ficticios por error.

## Despliegue y comprobación

Aplicar `089_inventory_item_imports.sql` antes de desplegar el backend y después el frontend. No hay cambios de datos históricos en la migración.

Pruebas: `node --test tests/inventory-import.integration.test.cjs` y las pruebas `tests/inventory-import.test.tsx` del frontend. Cubren conversión de cantidades y costos, revisión sin escrituras, límites, permisos, ubicación, duplicados, reintentos concurrentes y reversión ante fallos.
