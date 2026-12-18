# Decisiones de diseño

## Dos recorridos

La demanda de cotizaciones depende de los instrumentos populares y la cantidad de clientes conectados. El riesgo monetario se concentra en órdenes concurrentes de una misma cuenta. Por eso cada proceso de NestJS se inicia con un rol y se escala en forma independiente. Los adaptadores, contratos y validaciones se compilan juntos en una imagen. Las réplicas coordinan las escrituras mediante bloqueos de fila en PostgreSQL.

```mermaid
flowchart LR
  C[Cliente] --> G[API Gateway REST]
  G --> A[ALB privado]
  A --> R[Read API]
  A --> T[Trading API]
  R --> V[Valkey]
  R --> P[(PostgreSQL primario)]
  R --> D[(Reader de catálogo)]
  T --> P
  F[Data912 opcional] --> M[Market worker]
  M --> V
  M --> P
  S[Worker de ejecución V2] -->|comandos y reportes| P
  S -->|HTTP| X[Mercado simulado]
  E[Execution worker] -->|outbox| Q[SQS FIFO]
  Q --> E
  E -->|reconciliar| P
  C --> W[API Gateway WS]
  W --> L[Lambda de suscripción]
  L --> P
  E -->|instantáneas| W
```

## Cómo seguir una compra en el código

1. [PlaceOrder](../src/application/place-order.ts) abre una unidad de trabajo, comprueba la clave de idempotencia y consulta el disponible. El caso de uso depende de interfaces TypeScript.
2. [execution.ts](../src/domain/execution.ts) decide si aceptar la orden, a qué precio y en qué estado. [reservations.ts](../src/domain/reservations.ts) calcula cuánto queda comprometido por las órdenes abiertas.
3. Para cada ejecución, [ledger.ts](../src/domain/ledger.ts) calcula las transferencias y el costo promedio con aritmética decimal. [settlement.ts](../src/adapters/postgres/settlement.ts) persiste el resultado tanto para MARKET V1 como para reportes V2.
4. El repositorio registra el evento y el recibo antes del commit. [portfolio.ts](../src/domain/portfolio.ts) calcula el patrimonio a partir de los saldos, las reservas y los precios.

Drizzle traduce las operaciones a consultas. El esquema conserva claves únicas, restricciones, protección contra modificaciones del historial y notificaciones. El dominio se prueba sin NestJS ni PostgreSQL. Las pruebas con PostgreSQL real cubren la coordinación entre conexiones y el rollback.

## ¿Qué pasa con dos compras que compiten por el mismo dinero?

```mermaid
sequenceDiagram
  participant A as Cliente A
  participant B as Cliente B
  participant T as Trading API
  participant P as PostgreSQL
  A->>T: BUY 600 con clave A
  T->>P: Bloquear cuenta con 1000
  B->>T: BUY 600 con clave B
  T->>P: Esperar la misma fila
  T->>P: Guardar orden y evento, confirmar transacción
  T-->>A: NEW
  P-->>T: Cuenta bloqueada para B, reserva de 600
  T->>T: Calcular disponible de 400
  T->>P: Guardar rechazo y confirmar transacción
  T-->>B: REJECTED
```

[PostgresUnitOfWork](../src/adapters/postgres/unit-of-work.ts) usa una única conexión y transacción de Drizzle por comando. Todas las rutas que afectan recursos siguen el mismo orden de bloqueo, primero usuario y luego orden. Se serializan incluso activos distintos de una misma cuenta. Es una decisión conservadora que reduce la concurrencia por cuenta. Una clave repetida recupera su respuesta original. Una clave distinta vuelve a verificar la disponibilidad.

## ¿Cómo se reconstruye el patrimonio?

Cada fila de `ledger` expresa una transferencia con su contrapartida generada de signo opuesto. Una compra de diez PAMP a $925,85 crea un movimiento de −$9.258,50 en ARS y otro de +10 en PAMP, cada uno con su contrapartida. La clave primaria es ejecución y activo. `fills` y `ledger` impiden modificaciones o borrados por fila. `balances` se actualiza dentro de la misma transacción. `discrepancies` compara las cantidades materializadas contra la suma histórica.

Las reservas pendientes reducen el disponible. El patrimonio suma todo el efectivo y el valor de mercado de las posiciones. Si falta una cotización necesaria el total queda en null. El rendimiento abierto compara cierre y costo promedio ponderado. Una venta parcial conserva el costo unitario. La variación diaria compara cierre y cierre anterior.

El [SQL original](https://github.com/cocos-capital/cocos-challenge/blob/main/database.sql) se conserva en `db/00.sql`. La cuenta 1 compró 20 BMA y vendió 30. Conservar el movimiento histórico da −10 BMA y una anomalía con rendimiento abierto nulo. Las ventas nuevas requieren tenencia suficiente.

| Concepto                      | Valor inicial |
| ----------------------------- | ------------: |
| Efectivo                      |       753.000 |
| Reservas por 50 LOMA y 60 BMA |       125.500 |
| Disponible                    |       627.500 |
| 40 PAMP                       |        37.034 |
| 500 METR                      |       114.750 |
| −10 BMA                       |       −15.028 |
| Patrimonio                    |   **889.756** |

## ¿Cómo se recupera una respuesta perdida?

V1 ejecuta MARKET en la misma transacción. Una LIMIT permanece abierta hasta cancelarla. V2 utiliza saldos aislados y una saga con un mercado simulado que corre en otro proceso. Una orden elegible se ejecuta en dos partes salvo que sea de una sola unidad. El simulador limita el precio de compra al reservado. Si la cotización sube por encima, espera. V2 no replica un libro de ofertas ni condiciones reales de liquidez.

### Saga de ejecución V2

```mermaid
sequenceDiagram
  participant T as Trading API
  participant P as PostgreSQL
  participant W as Worker V2
  participant V as Mercado simulado HTTP
  T->>P: Guardar orden, reserva, recibo y outbox
  W->>P: Persistir comando y clave de idempotencia
  W->>V: Solicitar ejecución con la clave
  V-->>W: Devuelve un fill parcial, cancelación o sin ejecución
  W->>P: Registrar reporte y retirar comando en una transacción
  W->>P: Conciliar reporte, saldos, ledger y outbox
```

La llamada HTTP se hace después del commit del comando. PostgreSQL conserva la clave, la orden y la cotización enviada para que un timeout o reinicio permita repetir la misma solicitud. El worker mantiene como máximo un comando en vuelo por orden. El mercado simulado devuelve el mismo resultado para ese comando aunque el proceso se reinicie. Una integración con un mercado real tendría que respetar ese contrato de idempotencia y resolver resultados inciertos antes de liberar fondos.

Si se pide cancelar durante una llamada, se registra `CANCEL_PENDING`. El worker concilia cualquier ejecución en vuelo antes de solicitar la cancelación del remanente. Solo la confirmación externa libera lo pendiente. Si el servicio queda inaccesible, la reserva sigue viva y el worker reintenta. El operador puede inspeccionar las órdenes pendientes en `venue_commands`.

El consumidor aplica el reporte contra la reserva pendiente. Una cancelación concurrente conserva las ejecuciones que llegaron antes de la confirmación y libera únicamente el remanente. Después de 30 segundos en PENDING sin respuesta, la auditoría puede marcar IN_DOUBT. Se retienen los fondos hasta que exista evidencia. Un reporte tardío sigue siendo procesable. Si no llega, el caso requiere revisión de la fuente.

En AWS la outbox alimenta SQS FIFO por usuario. El consumidor consulta los reportes persistidos. El barrido periódico también procesa reportes pendientes, por eso una caída de la cola no impide liquidar. La clave de ejecución y el bloqueo de reportes protegen contra reentregas. En local se usa el barrido sin AWS.

## Observabilidad

Una solicitud HTTP genera una línea JSON al finalizar con método, plantilla de ruta, versión, estado, duración, servicio, `requestId` y `traceId`. Se acepta un `traceparent` W3C válido. Para evitar exponer datos financieros se registra una lista limitada de campos. Se excluyen cuerpos, cabeceras completas, credenciales, importes y parámetros de consulta. Los identificadores de correlación no sirven para autorizar operaciones ni deduplicar órdenes.

1. En trading, `order.receipt` vincula la operación con el ID de orden. PostgreSQL guarda el contexto por orden y lo incluye en el evento de outbox en la misma transacción del comando. Una cancelación nueva aporta sus propios IDs. Un reintento devuelve el comprobante original sin volver a emitir el evento.
2. En V2, `order.simulate` informa el reporte de ejecución. El conciliador registra `order.reconcile` tras confirmar cada fill. El proceso de ejecución registra también `ledger.audit` y marca discrepancias como errores.
3. Con SQS habilitado, `order.published` y `order.consumed` permiten identificar la entrega. Un trabajador toma una fila por 60 segundos con `SKIP LOCKED`. Otro trabajador puede avanzar con otra cuenta. La entrega es al menos una vez y los fills tienen ID único.

Para rastrear una operación en CloudWatch Logs Insights, seleccionar el grupo del entorno y reemplazar el ID de ejemplo.

```text
fields @timestamp, service, event, requestId, traceId, orderId, status, durationMs
| filter requestId = "muestra-42"
| sort @timestamp asc
```

La correlación entre procesos viaja en los eventos de negocio. La instrumentación opcional exporta spans de HTTP y PostgreSQL por OTLP. El repositorio no administra un colector ni reconstruye un árbol de spans de SQS.

## ¿Dónde escalar primero?

- El catálogo usa búsqueda por prefijo y trigramas sobre texto normalizado. Las búsquedas duran 60 segundos y las cotizaciones 5 segundos con una pequeña variación. Las cargas simultáneas se agrupan por proceso. Si la caché falla se consulta SQL.
- Reservas, órdenes e historial financiero leen el primario. El reader admite retraso en precios visualizados y catálogo. El motor usa el precio del primario.
- En local se usa LISTEN/NOTIFY. En AWS el registro de conexiones en PostgreSQL combina cambios sucesivos por revisión. Al crecer medir el costo del trigger por símbolo, el retraso de entrega y las conexiones por proceso. El siguiente paso para símbolos masivos sería separar el registro y distribuir por pub/sub.
- Observar latencia p95, espera de locks, uso de conexiones, ACU y antigüedad de mensajes antes de particionar. Usar `EXPLAIN (ANALYZE, BUFFERS)` con la consulta de búsqueda generada por Drizzle contra un catálogo representativo. Un scan secuencial sobre 66 filas es razonable.

## Evolución

Las dos versiones se mantienen en paralelo. Agregar campos opcionales conserva la versión. Para retirar una ruta, publicar la guía de migración y emitir `Deprecation` y `Sunset` al menos 90 días antes del retiro. Actualmente no hay rutas deprecadas. El despliegue de una imagen no cambia la versión pública.

Referencias de diseño y discusión en [System Design School](https://systemdesignschool.io/problems/robinhood/solution), [DEV](https://dev.to/gowthampotureddi/design-a-stock-trading-app-the-system-design-interview-walkthrough-4a78), [Observer en LeetCode](https://leetcode.com/discuss/post/613466/design-a-stock-trading-system/) y [Silver.dev](https://docs.silver.dev/interview-ready/system-design-interviews/system-design-meta).
