# Duración de sesión

Los tokens de acceso emitidos al iniciar sesión o completar la selección de rol duran al menos 24 horas desde su emisión (86.400 segundos). JWT_EXPIRES_IN recomienda 1d; los valores heredados 15m, 1h y 8h se elevan a 1d al emitir un token. Una configuración de 7d conserva su duración mayor. Esta política se aplica tanto al acceso HTTP como a las conexiones en tiempo real, que verifican el mismo token.

La consulta periódica GET /auth/session comprueba el acceso y no renueva el vencimiento. No hay un cierre por inactividad adicional en el frontend. El navegador conserva la sesión en sessionStorage por pestaña; cerrar la pestaña o el navegador puede exigir iniciar sesión de nuevo.

Los tokens ya emitidos conservan su vencimiento original. Para recibir la nueva duración, iniciar sesión de nuevo una vez terminada cualquier venta en curso. El despliegue no cambia contraseñas ni invalida sesiones existentes.

La ampliación no omite la verificación del token, su vencimiento, emisor, destinatario ni la versión de autenticación. Las bajas de usuarios, los cambios de contraseña y la retirada de permisos siguen comprobándose en el servidor. El token temporal de selección de rol conserva su duración de 10 minutos.

Validación: node --test tests/auth-session-duration.test.cjs. Usa claves y usuarios ficticios, sin consultar la base de datos ni utilizar credenciales de producción. Cubre configuraciones heredadas, el límite exacto de vencimiento, selección de rol y validación de credenciales del token.
