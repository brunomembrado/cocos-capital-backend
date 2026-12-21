# Cocos Capital · Backend de trading

[![quality](https://github.com/brunomembrado/cocos-capital-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/brunomembrado/cocos-capital-backend/actions/workflows/ci.yml)

**[Live API explorer](https://cocos-capital-sandbox.onrender.com)** · [Portfolio JSON](https://cocos-capital-sandbox.onrender.com/api/v1/portfolio)

Consultá la cartera y las cotizaciones históricas en Swagger. Para [crear y cancelar órdenes simuladas](docs/hosted-sandbox.md), ingresá la clave de demo en **Authorize**. Render Free puede demorar en arrancar tras un período de inactividad. La cartera de prueba es compartida y se reinicia al reemplazar la instancia.

Solución al [challenge de Cocos](https://github.com/cocos-capital/cocos-challenge/blob/main/backend-challenge.md). V1 reproduce la consigna. V2 permite ver cómo se reserva el dinero y cómo cambia la tenencia cuando una orden se ejecuta en partes. Todas las operaciones son simuladas.

[OpenAPI V1](docs/openapi-v1.json) · [OpenAPI V2](docs/openapi-v2.json) · [Postman](docs/cocos.postman_collection.json) · [Mapa del sistema](#arquitectura) · [Diseño y decisiones](docs/design.md) · [Operación en AWS](docs/aws.md)

[Especificaciones de órdenes](specs/README.md) · [Migraciones versionadas](docs/migrations.md) · [Saga de ejecución V2](docs/saga.md) · [Ledger y saldos](docs/ledger.md)

Para seguir una orden, empezá por [PlaceOrder](src/application/place-order.ts). Las reglas financieras están en [dominio](src/domain) y las transacciones de Drizzle en [PostgreSQL](src/adapters/postgres). Si tenés un volumen de la versión anterior, revisá [la migración](docs/aws.md#actualización-única-desde-las-migraciones-01-a-08) antes de actualizar.

## Los tres endpoints del challenge

| Requisito | Prueba local |
| --- | --- |
| Portfolio | [GET /api/v1/portfolio](http://127.0.0.1:3301/api/v1/portfolio) |
| Buscar activos | [GET /api/v1/instruments?q=banco%20macro](http://127.0.0.1:3301/api/v1/instruments?q=banco%20macro) |
| Enviar una orden | `POST http://127.0.0.1:3302/api/v1/orders` con el ejemplo de abajo |

Con los datos originales de la cuenta 1 se esperan $753.000 en efectivo y $627.500 disponibles. Las dos compras LIMIT abiertas reservan $125.500. La posición histórica de −10 BMA se muestra con `anomaly: true` y se bloquean nuevas ventas de ese instrumento hasta recuperar tenencia disponible.

## Probar en local

Solo necesitás Git y Docker con Compose v2 para levantar la demo. Si ya estás en la raíz del repositorio, ejecutá únicamente la última línea.

```sh
git clone https://github.com/brunomembrado/cocos-capital-backend.git
cd cocos-capital-backend
docker compose --profile sim up --build -d
```

Esperar a que respondan ambos `/health`. Las migraciones se ejecutan una vez por volumen. El perfil `sim` activa la saga de ejecución V2 y levanta un mercado simulado como servicio HTTP interno. Se puede omitir para evaluar V1. Sin actividad del simulador o del conciliador durante 30 segundos, las altas nuevas en V2 responden 503 sin reservar fondos. Los puertos se publican en loopback. En local, `X-Demo-User` permite elegir un usuario del fixture y vale 1 por defecto.

```sh
curl -s http://127.0.0.1:3301/api/v1/portfolio
curl -s 'http://127.0.0.1:3301/api/v1/instruments?q=banco%20macro'
curl -s http://127.0.0.1:3301/api/v1/quotes/PAMP

curl -s http://127.0.0.1:3302/api/v1/orders \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: ejemplo-1' \
  -d '{"ticker":"PAMP","side":"BUY","type":"MARKET","amount":"10000.00"}'

curl -s http://127.0.0.1:3302/api/v2/orders \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: ejemplo-2' \
  -d '{"ticker":"PAMP","side":"BUY","type":"LIMIT","size":4,"price":"950.00"}'
```

La primera compra adquiere 10 acciones al cierre de $925,85. La segunda empieza en `PENDING` y termina con dos ejecuciones de dos unidades a $925,85. Consultar la orden y sus ejecuciones en el puerto 3301 usando el ID devuelto.

| Operación                               | Ruta relativa a `/api/v1` o `/api/v2` | Puerto local |
| --------------------------------------- | ------------------------------------- | ------------ |
| Portfolio                               | `GET /portfolio`                      | 3301         |
| Buscar por nombre o ticker              | `GET /instruments?q=pampa`            | 3301         |
| Cotización                              | `GET /quotes/PAMP`                    | 3301         |
| Paginación por último ID, 50 por página | `GET /orders?cursor=100`              | 3301         |
| Consulta individual                     | `GET /orders/{id}`                    | 3301         |
| Ejecuciones V2                          | `GET /orders/{id}/fills`              | 3301         |
| Alta                                    | `POST /orders`                        | 3302         |
| Cancelar                                | `POST /orders/{id}/cancel`            | 3302         |
| Ticket de WebSocket                     | `POST /tickets`                       | 3301         |

Enviar `size` entero positivo o `amount` en pesos. Indicar `price` únicamente en LIMIT. Usar cadenas decimales para importes. Cada alta y cancelación requiere una clave de idempotencia nueva. Reintentar con la misma clave y cuerpo devuelve la respuesta original, aun si la orden ya cambió de estado. Consultar el estado actual por GET. Una reutilización incompatible devuelve 409. Los rechazos de negocio se guardan como órdenes `REJECTED` con su motivo y responden 201. Una solicitud mal formada devuelve 400.

## Arquitectura

### Demo pública y entorno local

[Swagger](https://cocos-capital-sandbox.onrender.com/) entra por un [proxy HTTP](demo/server.mjs) que separa las consultas públicas de las órdenes protegidas con `X-Demo-Key`. En Render, [un contenedor](demo/start.sh) ejecuta todos los procesos y usa cierres históricos.

[![Render. El proxy deriva consultas a Read y órdenes a Trading. Ambos usan PostgreSQL. Read también usa Redis. El simulador se comunica por HTTP con el mercado y Execution concilia los reportes.](docs/sandbox.png)](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Fsandbox.drawio)

[Abrir en draw.io](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Fsandbox.drawio) · [Archivo editable](docs/sandbox.drawio)

En [Docker Compose](compose.yaml) cada servicio corre en su propio contenedor. El cliente entra directamente a Read (`3301`) y Trading (`3302`). El perfil `sim` agrega el mercado simulado y el perfil `live` activa Data912. Los [WebSockets](#websockets-y-precios) se prueban en local o en AWS.

### AWS · diseño en Terraform

La [infraestructura de AWS](infra) está definida en Terraform y **no está desplegada**. El [diagrama editable en draw.io](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Farchitecture.drawio) tiene dos páginas y usa los [íconos oficiales de AWS](https://aws.amazon.com/architecture/icons/).

#### 1 · Topología de red

[![VPC de producción en dos zonas. API Gateway usa VPC Link para acceder al ALB de las subredes privadas. Las tareas de Fargate acceden a Aurora y Valkey. Cada subred privada sale a Internet por el NAT de su zona.](docs/architecture.png)](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Farchitecture.drawio)

Cada entorno tiene su propia [VPC](infra/network.tf). Las dos columnas muestran las subredes que comparten el mismo ALB, clúster ECS, clúster Aurora y caché. La ubicación de las tareas y del escritor de Aurora puede cambiar. En dev ambas zonas usan el NAT de la primera y Aurora tiene una sola instancia. El acceso administrativo por Client VPN se limita al puerto 5432 de PostgreSQL.

#### 2 · Comunicación entre servicios

[![Rutas HTTP de lectura y órdenes, saga V2, conexiones WebSocket, entrega mediante SQS y despliegue desde GitHub Actions.](docs/aws-flows.png)](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Farchitecture.drawio)

[Abrir las dos páginas en draw.io](https://app.diagrams.net/#Uhttps%3A%2F%2Fraw.githubusercontent.com%2Fbrunomembrado%2Fcocos-capital-backend%2Fmain%2Fdocs%2Farchitecture.drawio) · [Archivo editable](docs/architecture.drawio) · [Reglas del ALB y tareas ECS](infra/services.tf) · [WebSocket y Lambda](infra/websocket.tf)

Los componentes repetidos representan el mismo servicio en distintos recorridos. Las flechas indican llamadas o transferencias de datos. Las conexiones con dos puntas indican intercambio en ambos sentidos.

| Recorrido | Decisión de diseño |
| --- | --- |
| [Leer](src/application/reads.ts) | Las búsquedas tienen un TTL base de 60 s y las cotizaciones de 5 s. El catálogo puede usar una réplica. La cartera y las órdenes se leen del primario. |
| [Operar](src/application/place-order.ts) | Trading bloquea la cuenta y valida el disponible dentro de una transacción de Drizzle. En V1, MARKET liquida al último precio persistido y LIMIT queda en `NEW` con una reserva. |
| [Conciliar V2](docs/saga.md) | El simulador persiste el comando antes de llamar al mercado por HTTP. Execution toma el reporte de PostgreSQL y registra cada fill, sus [asientos](docs/ledger.md) y el evento en una transacción. |
| [Notificar](docs/design.md) | El outbox conserva eventos hasta su publicación en SQS FIFO. Execution también busca reportes pendientes en PostgreSQL. Ese barrido funciona en local y en Render sin SQS. |
| [Desplegar](docs/aws.md) | Con los roles de AWS configurados, GitHub Actions valida el código y Terraform, publica la imagen en ECR y ejecuta las migraciones. Las APIs usan blue/green. Los logs correlacionan solicitudes y eventos por ID. |

## WebSockets y precios

Instalar Node 24 y pnpm 12.23.0 para ejecutar los clientes de ejemplo.

```sh
pnpm install --frozen-lockfile
node examples/stream.mjs portfolio
VERSION=v2 node examples/stream.mjs orders
node examples/stream.mjs quote:PAMP
```

Cada conexión consume un ticket válido por 30 segundos. El cliente pide otro al reconectar. Se envían instantáneas por canal, con una vigencia máxima de conexión de 10 minutos. El historial REST permite recuperar ejecuciones tras una interrupción. En AWS configurar `READ` con la URL de la etapa, `WS` con el endpoint WSS y `TOKEN` con el token de acceso.

La demo por defecto usa los cierres históricos del 14 de julio de 2023. Para importar precios educativos de [Data912](https://data912.apidocs.ar/) cada minuto en un volumen separado, ejecutar con la demo anterior detenida

```sh
docker compose --profile sim stop
docker compose -p cocoslive --profile live --profile sim up --build -d
```

Usar `source`, `date` y `observed` para distinguir origen, fecha y momento de ingestión. Un valor sin cambios conserva la hora de la última actualización. La primera importación omite la variación diaria cuando solo hay historia de Cocos. Data912 no garantiza precios en tiempo real. Las MARKET usan el último valor persistido incluso fuera de horario. No conectar capital real.

## Pruebas

### Desarrollo guiado por especificaciones (Spec-Driven Development)

Las [reglas de aceptación](specs/README.md) vinculan cada decisión financiera con ejemplos ejecutables. Para modificar una regla, cambiá primero el ejemplo, verificá que falle por el motivo esperado y después extendé la implementación.

Una cancelación V2 ilustra el recorrido. Si el mercado confirma una ejecución parcial mientras el cliente cancela, la orden sigue en `CANCEL_PENDING`. El [dominio](src/domain/execution.ts) determina el estado, la [saga](src/application/execution-saga.ts) coordina la llamada al mercado y el [conciliador](src/adapters/postgres/jobs.ts) confirma el movimiento en PostgreSQL. La [prueba de integración](specs/orders.postgres.spec.ts) comprueba cuánto queda reservado.

Con las dependencias instaladas y Docker activo, `pnpm test:spec` ejecuta los casos de órdenes. El siguiente bloque corre la validación completa.

### Validación local

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test:unit
pnpm test
bash test/verify.sh
bash test/roles.sh
bash test/deployment.sh
pnpm audit --prod
```

`pnpm test:unit` verifica el 100 % de líneas, sentencias, funciones y ramas de dominio y aplicación sin base de datos. `pnpm test` exige esos mismos umbrales sobre todo `src`, incluyendo pruebas de integración con PostgreSQL efímero en Docker. Los tests de arranque aíslan servicios externos. El SQL, la migración, Docker y Terraform se comprueban por separado. `test/verify.sh` crea su propio proyecto Compose con PostgreSQL y Redis en los puertos de API 13301 y 13302. Al terminar elimina solamente su volumen temporal. `pnpm e2e` ejecuta el mismo script aislado para preservar las operaciones de la demo.

Un emisor local de prueba firma tokens RS256 efímeros para verificar firma, vencimiento, emisor, cliente, scope y asociación de cuenta sobre la imagen de producción. La regresión comprueba las 17 operaciones contra sus esquemas de respuesta OpenAPI, incluye reintentos y carreras, recorre el WebSocket y verifica el ledger, la correlación de logs y la recuperación al caer Redis. `test/roles.sh` prueba los [permisos de los seis servicios](docs/roles.md) en otro PostgreSQL efímero. `test/deployment.sh` simula AWS y Docker para probar los caminos de despliegue y reversión.

### Procedencia de los datos

Compose arranca sin credenciales externas con [el SQL original](db/00.sql). La verificación opcional `bash test/verify.sh --neon` solicita la URL de Neon por entrada oculta. Abre una transacción de solo lectura, compara las cuatro tablas completas contra el SQL por ID y carga la instantánea en un PostgreSQL efímero. Las migraciones, las órdenes y las pruebas destructivas se ejecutan en esa copia local. La verificación del 17 de diciembre de 2026 dio coincidencia de los 4 usuarios, 66 instrumentos, 126 precios y 11 órdenes. La URL queda fuera de GitHub Actions y del repositorio.

### Seguir una solicitud

```sh
curl -i -H 'X-Request-Id: muestra-42' http://127.0.0.1:3301/api/v1/portfolio
docker compose --profile sim logs --no-log-prefix | grep muestra-42
```

Cada respuesta incluye `X-Request-Id` y `X-Trace-Id`. Para una orden V2, agregar la misma cabecera al POST con una clave de idempotencia nueva y seguir los eventos del [recorrido de una orden](docs/design.md#observabilidad). El colector OpenTelemetry es opcional.

### Carga

Para medir lecturas con k6 frente a la instancia local ejecutar `k6 run test/load.js`. El 17 de diciembre de 2026 se midieron 6.741 solicitudes, p95 de 18,14 ms y cero errores HTTP con 20 usuarios virtuales durante 30 segundos en Docker local y el conjunto de datos de ejemplo. Esa muestra no estima la capacidad de producción.

Para detener sin perder los datos ejecutar `docker compose --profile sim down`. El perfil de precios se detiene con `docker compose -p cocoslive --profile live --profile sim down`.
