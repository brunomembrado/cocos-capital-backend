import { database, migrate } from "./database";

const { pool } = database("migrations");
const history = async () =>
  (
    await pool.query(
      "select file, checksum, applied_at from migrations where checksum is not null order by file",
    )
  ).rows;
const accountSnapshot = async () =>
  (
    await pool.query(
      "select (select count(*) from orders) as orders, (select count(*) from ledger) as ledger",
    )
  ).rows[0];

test("migration runs serialize and applied SQL is immutable", async () => {
  const before = await history();
  expect(before.map((row) => row.file)).toEqual([
    "0001_trading_baseline",
    "0002_venue_saga",
  ]);
  const accounts = await accountSnapshot();
  await Promise.all([migrate(pool), migrate(pool)]);
  expect(await history()).toEqual(before);
  expect(await accountSnapshot()).toEqual(accounts);

  await pool.query("update migrations set checksum='changed' where file=$1", [
    before[1].file,
  ]);
  try {
    await expect(migrate(pool)).rejects.toThrow(
      "Checksum mismatch for 0002_venue_saga",
    );
    expect(await accountSnapshot()).toEqual(accounts);
  } finally {
    await pool.query("update migrations set checksum=$1 where file=$2", [
      before[1].checksum,
      before[1].file,
    ]);
  }
});

test("adopts the deployed history without replaying DDL or replacing data", async () => {
  const tables = await accountSnapshot();
  await pool.query("delete from migrations where checksum is not null");
  await pool.query(
    "alter table migrations drop column checksum, drop column applied_at",
  );
  await migrate(pool);
  expect(await history()).toHaveLength(2);
  expect(await accountSnapshot()).toEqual(tables);
  expect(
    (await pool.query("select count(*) from discrepancies")).rows[0].count,
  ).toBe("0");
});

test("upgrades a database that has the trading schema and predates the saga", async () => {
  const accounts = await accountSnapshot();
  await pool.query("drop table venue_commands");
  await pool.query(
    "delete from migrations where file in ('venue-v1', '0002_venue_saga', '0001_trading_baseline')",
  );
  await migrate(pool);
  expect(await history()).toHaveLength(2);
  expect(await accountSnapshot()).toEqual(accounts);
  expect(
    (await pool.query("select count(*) from venue_commands")).rows[0].count,
  ).toBe("0");
});
