test("preload installs HTTP and PostgreSQL instrumentation with sanitized attributes", () => {
  const start = jest.fn();
  const create = jest.fn().mockReturnValue({ start });
  jest.doMock("@opentelemetry/sdk-node", () => ({ NodeSDK: create }));
  require("../src/telemetry");
  const [http, pg] = create.mock.calls[0][0].instrumentations;
  expect(start).toHaveBeenCalledTimes(1);
  expect(http.getConfig().startIncomingSpanHook()).toMatchObject({
    "url.query": "[redacted]",
    "url.path": "[redacted]",
  });
  expect(http.getConfig().startOutgoingSpanHook()).toMatchObject({
    "url.full": "[redacted]",
  });
  const span = { setAttribute: jest.fn() };
  expect(pg.getConfig().enhancedDatabaseReporting).toBe(false);
  pg.getConfig().requestHook(span);
  expect(span.setAttribute).toHaveBeenCalledWith("db.query.text", "[redacted]");
});
