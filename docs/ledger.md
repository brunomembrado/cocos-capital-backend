# Ledger y saldos

El saldo de una cuenta responde cuánto efectivo o cuántas unidades tiene ahora. El ledger permite explicar de dónde salió esa cantidad y auditarla por ejecución. Guardamos ambos porque cumplen funciones distintas. Leer la cartera desde `balances` evita sumar todo el historial en cada consulta. La vista `discrepancies` vuelve a calcular las cantidades del ledger y las compara con los saldos materializados.

## Qué se registra

Una compra de 10 PAMP a $925,85 genera un fill y dos transferencias:

| Activo | Movimiento del cliente | Contrapartida |
| --- | ---: | ---: |
| ARS | −9.258,50 | +9.258,50 |
| PAMP | +10 | −10 |

Cada fila guarda el movimiento del cliente y PostgreSQL genera la contrapartida con el signo inverso. El equilibrio se verifica por activo. El modelo representa la contrapartida de liquidación de la demo como una columna generada. Un libro contable general requeriría cuentas de contrapartida explícitas para conciliar por custodio, comisiones y otras obligaciones.

- **Identidad.** La clave de un movimiento es `(fill, asset)`. Cada fill tiene un identificador único. El motor usa decimales para cantidades y precios.
- **Historial.** Las filas de `fills` y `ledger` son append-only para los roles operativos. Se preserva el movimiento original para auditoría. Una reversión financiera requeriría nuevos movimientos con una referencia al original.
- **Atomicidad.** Al conciliar, [bookFill](../src/adapters/postgres/settlement.ts) escribe el fill, los movimientos y los saldos bajo el mismo bloqueo de cuenta y dentro de la misma transacción. La conciliación también confirma el estado de la orden y el outbox. Un fallo revierte todo el conjunto.
- **Reservas.** Las órdenes pendientes reducen el efectivo o la tenencia disponible. Se calculan desde la cantidad que falta ejecutar. Recién al confirmar un fill cambian las cantidades asentadas en el ledger.
- **Costo.** Las compras actualizan el costo promedio ponderado. Las ventas reducen la cantidad y conservan el costo unitario del remanente. La auditoría actual compara cantidades por cuenta, versión y activo y la correspondencia entre reportes aplicados y fills.

Las reglas viven en [ledger.ts](../src/domain/ledger.ts) y [reservations.ts](../src/domain/reservations.ts). Las restricciones y la vista de auditoría se definen en [la migración contable](../db/migrations/0001_trading_baseline/02_accounting.sql).
