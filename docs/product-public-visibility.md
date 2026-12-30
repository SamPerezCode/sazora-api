# Product visibility in the public menu

The shared product creation/edit form exposes **Mostrar en el menú público**,
using the existing accessible switch component. Creation starts enabled, matching
the existing database default. Editing starts from the saved value. The product
detail shows the configured public visibility.

Normal and combo creation, partial updates, detail and list responses support
`isPubliclyVisible`. JSON booleans and the multipart strings `true`/`false` are
accepted; omitted update fields preserve the saved value. Image and status edits
retain the flag. The existing `products.is_publicly_visible` column from migration
030 is reused, so no migration or bulk update of products is needed.

Public menu reads and public request admission already filter this column.
Visibility does not change product activation, public orderability, inventory
links, combo composition or internal commercial availability. Category visibility
and active catalog/preparation-area checks continue to apply.

Validated with disposable MySQL for normal and combo creation, visibility-only
updates, preserving hidden products during unrelated edits, public menu filtering,
tenant separation and multipart parsing. UI tests cover the initial switch value,
editing hidden products/combos, disabled forms, JSON/multipart serialization and
legacy response compatibility.
