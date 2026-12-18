# Permisos por servicio

En AWS, cada proceso se conecta a la base de Cocos con un usuario de PostgreSQL distinto. Los permisos aíslan servicios. Dentro de cada API, el JWT y la asociación de identidades delimitan la cuenta del usuario. Las consultas siguen necesitando el filtro por cuenta, ya que los roles se comparten entre réplicas de un servicio y no hay políticas RLS por cliente.

| Rol de PostgreSQL | Acceso |
| --- | --- |
| `cocos_read` | Consulta identidades, cartera, mercado, órdenes y ejecuciones. Emite tickets de conexión. |
| `cocos_trading` | Resuelve identidades y registra órdenes, cancelaciones, recibos y eventos. |
| `cocos_socket` | Consume tickets y registra o elimina conexiones. La Lambda lee su propio secreto. |
| `cocos_execution` | Concilia reportes, ejecuta la auditoría, procesa el outbox y entrega actualizaciones de cartera, órdenes y cotizaciones. Es el único proceso con acceso a SQS y a `ManageConnections`. |
| `cocos_market` | Lee instrumentos y precios e inserta cotizaciones de demostración en dev. |
| `cocos_simulator` | Ejecuta la simulación de reportes cuando está habilitada. |

[La migración](../db/roles.cjs) limita los permisos directos por tabla y columna. Trading y ejecución pueden insertar ejecuciones y asientos, actualizar cantidades y costos en saldos y cambiar estado, cantidad ejecutada y fecha de las órdenes. Ninguno puede modificar ni borrar ejecuciones o asientos existentes. El permiso sobre `users.lock_marker` habilita el bloqueo de la cuenta sin conceder escritura sobre datos personales. El simulador puede cambiar estado y fecha y publicar reportes. Estas credenciales permiten escrituras directas, por lo que las reglas financieras dependen de que todo escritor use el flujo transaccional de TypeScript.

## Configuración y rotación

Usar un clúster dedicado por ambiente. Seguir el [bootstrap de AWS](aws.md) para que Terraform cree los secretos bajo `cocos-<ambiente>/db/<servicio>`. Generar cada valor en Secrets Manager como JSON con una propiedad `password`, aleatoria y única de al menos 24 caracteres. Terraform guarda únicamente las referencias. El rol de ejecución de cada tarea ECS permite que el agente de ECS le inyecte su contraseña como `PGPASSWORD`.

Solo la tarea `migrate` recibe la credencial administrada de Aurora y las variables `APP_<SERVICIO>_PASSWORD` de los servicios activos. Ejecutarla en la base de destino antes de iniciar los servicios. La migración configura SCRAM, actualiza contraseñas y permisos y deshabilita el inicio de sesión de roles opcionales que dejaron de utilizarse. Una contraseña obligatoria ausente, demasiado corta o repetida revierte la transacción. Evitar el registro de parámetros SQL y de variables de entorno.

Para rotar una credencial reservar una ventana de mantenimiento. Actualizar el secreto, ejecutar la tarea de migración, reemplazar las tareas afectadas y reinicializar la Lambda si cambió su contraseña. Verificar nuevas conexiones y cerrar las sesiones anteriores. Durante la rotación los procesos con la contraseña vieja pueden fallar al reconectar. Si se actualiza una instalación que usaba el usuario compartido `runtime`, retirar su acceso y su secreto cuando ya no existan tareas que lo usen.

## Prueba local

Compose mantiene una credencial local de desarrollo para facilitar la evaluación. La prueba de permisos usa otra instancia efímera de PostgreSQL 17 en loopback, un migrador con `CREATEROLE` sin privilegios de superusuario y seis conexiones reales. Requiere Docker, Node, pnpm y OpenSSL.

```sh
pnpm build
bash test/roles.sh
```

La prueba verifica la rotación, los accesos permitidos y las denegaciones por rol. Ejecuta los adaptadores contra PostgreSQL, comprueba el orden del outbox con una fila bloqueada en otra conexión y valida el retiro de los roles opcionales. Usa sustitutos locales para Data912, SQS y el envío WebSocket. Los permisos IAM y el acceso a Aurora requieren una prueba adicional en AWS.
