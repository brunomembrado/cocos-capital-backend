# Especificaciones de órdenes

Antes de cambiar una regla, escribí un ejemplo que falle con el comportamiento actual. Indicá la versión, el estado inicial, la acción y el resultado observable. Si cambia el contrato HTTP, actualizá [V1](../docs/openapi-v1.json) o [V2](../docs/openapi-v2.json) y sus [pruebas de contrato](../test/contracts.mjs).

Ejecutá `pnpm test:spec` desde la raíz con Docker activo. Jest usa PostgreSQL 17 descartable y el historial de la demo. Los ejemplos también se ejecutan en CI con `pnpm test`. Para cambiar una regla financiera, revisá tanto el estado de la orden como el dinero o los títulos que quedan disponibles.

## Reglas de aceptación

| Caso                                         | Resultado que debe poder observar el cliente                                                                               | Prueba                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Dos compras compiten por el mismo disponible | Si alcanza para una sola, una queda ejecutada y la otra rechazada.                                                         | [Concurrencia](../test/postgres.spec.ts)      |
| Dos altas idénticas llegan juntas            | La misma cuenta, versión y clave devuelven el mismo recibo. Cambiar el cuerpo con esa clave produce conflicto.             | [Idempotencia V1](orders.postgres.spec.ts)    |
| Se cancela una LIMIT abierta                 | V1 libera la reserva en el acto. V2 espera confirmación del mercado.                                                       | [Cancelación](cancellation.spec.ts)           |
| La respuesta HTTP tarda                      | Otra conexión puede cancelar. Si llega un fill válido, se registra antes de liberar el remanente.                          | [Ejecución externa](orders.postgres.spec.ts)  |
| Se pierde la respuesta del mercado           | El reintento conserva clave, orden y precio. Una respuesta vieja no puede retirar un comando nuevo.                        | [Respuesta perdida](../test/postgres.spec.ts) |
| Falla la escritura del evento                | El reporte sigue pendiente. Ni los saldos ni los asientos cambian. Dos reintentos concurrentes contabilizan un único fill. | [Atomicidad](orders.postgres.spec.ts)         |

## Ejemplo de compensación

Una compra de cuatro títulos a $10 parte de $100 en efectivo. Ya se ejecutaron dos cuando el cliente pide cancelar. Cada fila representa una alternativa desde ese mismo punto.

| Respuesta del mercado     | Estado           | Ejecutados | Efectivo | Reserva | Disponible |
| ------------------------- | ---------------- | ---------: | -------: | ------: | ---------: |
| Aún sin respuesta         | `CANCEL_PENDING` |          2 |      $80 |     $20 |        $60 |
| Confirma la cancelación   | `CANCELLED`      |          2 |      $80 |      $0 |        $80 |
| Ejecuta uno más           | `CANCEL_PENDING` |          3 |      $70 |     $10 |        $60 |
| Ejecuta los dos restantes | `FILLED`         |          4 |      $60 |      $0 |        $60 |

La [saga](../docs/saga.md) libera la reserva pendiente cuando recibe confirmación. Los movimientos por ejecuciones confirmadas permanecen en el [ledger](../docs/ledger.md).
