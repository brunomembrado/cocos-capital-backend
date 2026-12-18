# Migraciones de PostgreSQL

La tarea `migrate` de Docker Compose y ECS ejecuta el mismo [runner](../db/migrations/runner.cjs). Los cambios versionados viven en [`db/migrations`](../db/migrations).

| Versión | Qué aplica |
| --- | --- |
| `0001_trading_baseline` | Esquema base, catálogo, ledger, saldos, streaming y restricciones. Incluye la ruta de actualización desde las migraciones históricas `01.sql` a `08.sql`. |
| `0002_venue_saga` | Tabla e índice para los comandos pendientes del mercado V2. |

El runner ordena las carpetas por versión, toma un bloqueo asesor de PostgreSQL y aplica los cambios pendientes junto con sus registros de historial y los permisos de los servicios. Ante un fallo se revierte la transacción completa. La tabla `migrations` guarda el nombre, el SHA-256 del SQL y el momento en que el runner registró la versión. El runner falla si cambia el SQL de una versión registrada.

Las bases con los registros anteriores `typescript-v1` o `venue-v1` adoptan los nombres versionados sin recrear tablas ni volver a cargar datos. En ese caso, `applied_at` registra la adopción. Las instalaciones nuevas cargan el catálogo en AWS y el fixture de Cocos en Compose. Los datos de demo entran solo al crear la base. Para una base con `08.sql`, seguir el [procedimiento de mantenimiento](aws.md#actualización-única-desde-las-migraciones-01-a-08).

## Agregar un cambio

1. Crear la siguiente carpeta numerada, por ejemplo `db/migrations/0003_nombre_del_cambio/up.sql`.
2. Actualizar las definiciones de Drizzle que consume la aplicación y probar la instalación limpia y la actualización.
3. Para un cambio incompatible, agregar primero el esquema que puedan usar ambas versiones. Retirar las columnas o restricciones antiguas en otra versión, después de actualizar los consumidores.

La estrategia es avanzar con otra migración si hay que corregir el esquema. Revertir la imagen en ECS deja aplicadas las migraciones. Antes de una migración destructiva verificar que existe una copia recuperable.

```sh
docker compose --profile sim up --build -d
pnpm test
```

Las pruebas de integración usan un PostgreSQL efímero con el mismo runner. Verifican la ejecución concurrente, la adopción del historial anterior y el rechazo de cambios a una migración registrada.
