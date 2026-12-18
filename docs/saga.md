# Saga de ejecución de órdenes V2

Una orden V2 involucra dos sistemas. Cocos controla la reserva y el ledger en PostgreSQL. El mercado simulado responde por HTTP y puede tardar, devolver una ejecución parcial o confirmar una cancelación. La saga conserva el progreso mediante transacciones locales y permite continuar después de un fallo de red o del worker.

```mermaid
sequenceDiagram
  participant A as Trading API
  participant P as PostgreSQL
  participant W as Worker V2
  participant M as Mercado HTTP
  A->>P: Confirmar orden, reserva, recibo y outbox
  W->>P: Guardar comando y clave de idempotencia
  W->>M: Enviar comando HTTP
  M-->>W: Devolver resultado
  W->>P: Guardar reporte y retirar comando
  W->>P: Conciliar reporte, saldos, ledger y outbox
```

| Paso | Garantía |
| --- | --- |
| Aceptar la orden | Se bloquea la cuenta y se valida el disponible. La orden abierta representa la reserva. El recibo y el evento quedan en la misma transacción. |
| Preparar la llamada | `venue_commands` guarda un comando por orden con la clave y una copia de la orden y de la cotización. El commit ocurre antes de iniciar HTTP. |
| Recibir el resultado | El worker valida la respuesta. Registra el reporte y retira el comando en una sola transacción. Un resultado tardío para un comando ya retirado se descarta. |
| Conciliar | Se bloquean la cuenta y la orden en ese orden. El fill, el ledger, la proyección de saldos, el estado de la orden, el reporte aplicado y el evento se confirman juntos. |

El flujo comienza en [PlaceOrder](../src/application/place-order.ts), continúa en el [worker](../src/adapters/postgres/jobs.ts) y cruza la red por el [adaptador del mercado](../src/adapters/venue.ts).

## Timeouts y compensación

- **Timeout después de ejecutar.** La reserva se conserva. El worker reenvía el mismo comando y la misma clave. El simulador calcula el mismo resultado a partir de esa solicitud congelada. Para un proveedor real se necesita idempotencia en el mercado y una consulta por identificador para reconciliar resultados inciertos.
- **El worker cae después de guardar el reporte.** El conciliador encuentra el reporte pendiente y termina el asiento al reiniciar.
- **El cliente cancela con una ejecución en vuelo.** La orden pasa a `CANCEL_PENDING`. Se concilia primero el fill que estaba en curso y después se pide cancelar el resto. La confirmación libera solo el remanente. Cada fill ya confirmado conserva sus movimientos.
- **El mercado sigue caído.** El comando permanece en `venue_commands` y la reserva sigue vigente. Para investigar, buscar la orden, el comando, sus reportes y los eventos con la traza original.

Por ejemplo, una compra de cuatro PAMP a $925,85 reserva $3.703,40. El primer fill de dos unidades liquida $1.851,70. Si el mercado confirma la cancelación de las otras dos, se liberan los $1.851,70 restantes. La cartera conserva las dos unidades compradas.

V1 liquida MARKET contra el último cierre en una única transacción y deja las LIMIT en `NEW`. La saga corresponde a V2.
