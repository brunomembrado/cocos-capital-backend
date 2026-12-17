// The target is a dedicated Cocos database. Always run inside migrate's transaction.
const permissions = {
  read: `
    GRANT SELECT(id) ON users TO cocos_read;
    GRANT SELECT ON identities, orders, fills, quotes TO cocos_read;
    GRANT EXECUTE ON FUNCTION portfolio(int,int), search_assets(text) TO cocos_read;
    GRANT INSERT(userid,version), SELECT(token,expires) ON tickets TO cocos_read;`,
  trading: `
    GRANT SELECT ON identities TO cocos_trading;
    GRANT EXECUTE ON FUNCTION submit_command(int,int,text,jsonb,int,text,text) TO cocos_trading;`,
  socket: `
    GRANT SELECT, DELETE ON tickets TO cocos_socket;
    GRANT INSERT(connection,userid,version,channel), SELECT(connection), DELETE ON sockets TO cocos_socket;`,
  execution: `
    GRANT EXECUTE ON FUNCTION execution_step(text,int), audit(), portfolio(int,int) TO cocos_execution;
    GRANT SELECT(id) ON users TO cocos_execution;
    GRANT SELECT ON orders, quotes TO cocos_execution;
    GRANT SELECT, UPDATE(sent,lease_until,attempts) ON outbox TO cocos_execution;
    GRANT SELECT, UPDATE(delivered), DELETE ON sockets TO cocos_execution;`,
  market: `
    GRANT SELECT ON quotes TO cocos_market;
    GRANT SELECT(id,ticker) ON instruments TO cocos_market;
    GRANT INSERT(instrumentid,date,close,previousclose,source,observed), SELECT(instrumentid) ON marketdata TO cocos_market;
    GRANT USAGE ON SEQUENCE marketdata_id_seq TO cocos_market;`,
  simulator: `
    GRANT EXECUTE ON FUNCTION execution_step(text,int) TO cocos_simulator;`,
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
    ALTER FUNCTION submit_command(int,int,text,jsonb,int,text,text) SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
    ALTER FUNCTION execution_step(text,int) SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
    ALTER FUNCTION audit() SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
    ALTER FUNCTION portfolio(int,int) SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
    ALTER FUNCTION search_assets(text) SECURITY DEFINER SET search_path = pg_catalog,public,pg_temp;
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
