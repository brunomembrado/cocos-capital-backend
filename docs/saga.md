# Saga de ejecución de órdenes V2

Una orden V2 involucra dos sistemas. Cocos controla la reserva y el ledger en PostgreSQL. El mercado simulado responde por HTTP y puede tardar, devolver una ejecución parcial o confirmar una cancelación. La saga conserva el progreso mediante transacciones locales y permite continuar después de un fallo de red o del worker.

```mermaid
sequenceDiagram
  participant A as Trading API
  participant P as PostgreSQL
  participant S as Simulador V2
  participant M as Mercado HTTP
  participant E as Execution
  A->>P: T1 · Orden, recibo y outbox
  S->>P: T2 · Guardar comando y clave
  P-->>S: Commit
  Note over S,M: Sin bloqueos de PostgreSQL durante HTTP
  S->>M: Enviar comando
  alt Respuesta perdida
    S->>M: Reenviar con la misma clave al vencer el plazo
  end
  M-->>S: Reporte
  S->>P: T3 · Guardar reporte y retirar comando
  E->>P: T4 · Liquidar y marcar reporte aplicado
```

Cada paso T1–T4 es una transacción local. El diagrama sigue una orden aceptada que recibe un reporte. Si el mercado responde sin cruce, T3 retira el comando y una orden `PENDING` pasa a `NEW`. En ese caso no hay reporte para T4.

| Paso | Garantía |
| --- | --- |
| [T1 · Aceptar](../src/adapters/postgres/unit-of-work.ts) | Se bloquea la cuenta y se valida el disponible. La orden abierta representa la reserva. El recibo y el evento quedan en la misma transacción. |
| [T2 · Preparar](../src/adapters/postgres/venue-commands.ts) | `venue_commands` guarda un comando por orden con la clave y una copia de la orden y de la cotización. El commit ocurre antes de iniciar HTTP. |
| [T3 · Recibir](../src/adapters/postgres/venue-commands.ts) | El worker valida la respuesta. Registra el reporte y retira el comando en una sola transacción. Un resultado tardío para un comando ya retirado se descarta. |
| [T4 · Conciliar](../src/adapters/postgres/jobs.ts) | Se bloquean la cuenta y la orden en ese orden. El fill, el ledger, la proyección de saldos, el estado de la orden, el reporte aplicado y el evento se confirman juntos. |

[dispatchNext](../src/application/execution-saga.ts) llama al [mercado](../src/adapters/venue.ts) entre T2 y T3. En ese intervalo otra conexión puede pedir la cancelación. Al recibir la respuesta, T3 vuelve a leer la orden bloqueada y verifica la clave del comando vigente.

T4 toma un reporte pendiente con `FOR UPDATE SKIP LOCKED`, bloquea la cuenta y después la orden. Un segundo worker puede seguir procesando otros reportes. Si falla el outbox, PostgreSQL revierte T4 y el reporte guardado en T3 queda disponible para reintentar. Las [pruebas con PostgreSQL](../specs/orders.postgres.spec.ts) reproducen ambas situaciones.

## Timeouts y compensación

- **Timeout después de ejecutar.** La reserva se conserva. El worker reenvía el mismo comando y la misma clave. El simulador calcula el mismo resultado a partir de esa solicitud congelada. Para un proveedor real se necesita idempotencia en el mercado y una consulta por identificador para reconciliar resultados inciertos.
- **El worker cae después de guardar el reporte.** El conciliador encuentra el reporte pendiente y termina el asiento al reiniciar.
- **El cliente cancela con una ejecución en vuelo.** La orden pasa a `CANCEL_PENDING`. Se concilia primero el fill que estaba en curso y después se pide cancelar el resto. La confirmación libera solo el remanente. Cada fill ya confirmado conserva sus movimientos.
- **El mercado sigue caído.** El comando permanece en `venue_commands` y la reserva sigue vigente. Para investigar, buscar la orden, el comando, sus reportes y los eventos con la traza original.

Por ejemplo, una compra de cuatro PAMP a $925,85 reserva $3.703,40. El primer fill de dos unidades liquida $1.851,70. Si el mercado confirma la cancelación de las otras dos, se liberan los $1.851,70 restantes. La cartera conserva las dos unidades compradas.

V1 liquida MARKET contra el último cierre en una única transacción y deja las LIMIT en `NEW`. La saga corresponde a V2.
