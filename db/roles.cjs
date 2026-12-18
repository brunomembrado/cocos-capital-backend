// Only account writers may book fills. No runtime role can rewrite ledger history.
function writer(role) {
  return `
 GRANT SELECT(id),UPDATE(lock_marker) ON users TO ${role};
 GRANT SELECT ON orders, quotes, instruments, balances, ledger, fills, order_context TO ${role};
 GRANT UPDATE(status,filled,updated) ON orders TO ${role};
 GRANT INSERT ON fills,ledger,outbox TO ${role};
 GRANT INSERT,UPDATE(qty,average) ON balances TO ${role};
 GRANT USAGE ON SEQUENCE outbox_id_seq TO ${role};`;
}
const permissions = {
  read: `
 GRANT SELECT(id) ON users TO cocos_read;
 GRANT SELECT ON identities,orders,fills,quotes,instruments,balances TO cocos_read;
 GRANT INSERT,SELECT(token,expires) ON tickets TO cocos_read;`,
  trading:
    writer("cocos_trading") +
    `
 GRANT SELECT ON identities,worker_health TO cocos_trading;
 GRANT INSERT ON orders TO cocos_trading;
 GRANT INSERT,UPDATE(request_id,trace_id) ON order_context TO cocos_trading;
 GRANT INSERT,SELECT ON requests TO cocos_trading;
 GRANT USAGE ON SEQUENCE orders_id_seq TO cocos_trading;`,
  socket: `
 GRANT SELECT,DELETE ON tickets TO cocos_socket;
 GRANT INSERT,SELECT(connection),DELETE ON sockets TO cocos_socket;`,
  execution:
    writer("cocos_execution") +
    `
 GRANT SELECT ON discrepancies,venue_commands TO cocos_execution;
 GRANT SELECT,UPDATE(applied) ON reports TO cocos_execution;
 GRANT SELECT,INSERT,UPDATE(seen_at) ON worker_health TO cocos_execution;
 GRANT SELECT,UPDATE(sent,lease_until,attempts) ON outbox TO cocos_execution;
 GRANT SELECT,UPDATE(delivered),DELETE ON sockets TO cocos_execution;
 GRANT SELECT(expires),DELETE ON tickets TO cocos_execution;`,
  simulator: `
 GRANT SELECT ON quotes,orders,order_context TO cocos_simulator;
 GRANT UPDATE(status,updated) ON orders TO cocos_simulator;
 GRANT INSERT,SELECT ON reports TO cocos_simulator;
 GRANT SELECT,INSERT,DELETE,UPDATE(retry_at) ON venue_commands TO cocos_simulator;
 GRANT SELECT,INSERT,UPDATE(seen_at) ON worker_health TO cocos_simulator;`,
  market: `
 GRANT SELECT ON quotes TO cocos_market;
 GRANT SELECT(id,ticker) ON instruments TO cocos_market;
 GRANT INSERT ON marketdata TO cocos_market;
 GRANT USAGE ON SEQUENCE marketdata_id_seq TO cocos_market;`,
};
module.exports = async (db, env) => {
  const required = ["read", "trading", "socket", "execution"];
  const services = Object.keys(permissions);
  const password = (name) => env[`APP_${name.toUpperCase()}_PASSWORD`];
  if (env.APP_PASSWORD)
    throw Error("Shared runtime credentials are unsupported");
  if (env.NODE_ENV !== "production" && !services.some(password)) return;
  const secrets = services.map(password).filter(Boolean);
  if (
    !required.every(password) ||
    secrets.some((s) => s.length < 24) ||
    new Set(secrets).size !== secrets.length
  )
    throw Error("Missing, weak or reused database credentials");

  await db.query(`
    SET LOCAL password_encryption = 'scram-sha-256';
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
    -- Restrict application routines, leaving extension functions untouched.
    DO $$ DECLARE f regprocedure;
    BEGIN
      FOR f IN SELECT oid::regprocedure FROM pg_proc p
        WHERE pronamespace='public'::regnamespace AND proowner=current_user::regrole
          AND prokind='f' AND NOT EXISTS (SELECT FROM pg_depend
            WHERE classid='pg_proc'::regclass AND objid=p.oid AND deptype='e')
      LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
      END LOOP;
    END $$;
    ALTER FUNCTION wake_subscribers() SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
  `);
  for (const name of services) {
    const role = "cocos_" + name; // fixed allowlist, never from the environment
    const exists = (
      await db.query("SELECT FROM pg_roles WHERE rolname=$1", [role])
    ).rowCount;
    if (!exists && !password(name)) continue;
    if (!exists) await db.query(`CREATE ROLE ${role} NOLOGIN`);
    await db.query(`
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${role};
      REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM ${role};
    `);
    if (!password(name)) {
      await db.query(`ALTER ROLE ${role} NOLOGIN PASSWORD NULL`);
      continue;
    }
    // Bind the secret separately. Never put it in query text or migration logs.
    await db.query("SELECT set_config('cocos.password',$1,true)", [
      password(name),
    ]);
    await db.query(`
      DO $$ BEGIN
        EXECUTE format('ALTER ROLE ${role} LOGIN PASSWORD %L', current_setting('cocos.password'));
      END $$;
      GRANT USAGE ON SCHEMA public TO ${role};
      ${permissions[name]}
    `);
  }
};
