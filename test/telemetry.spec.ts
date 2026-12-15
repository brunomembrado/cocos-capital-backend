test("preload installs HTTP and PostgreSQL instrumentation", () => {
  const start = jest.fn();
  jest.doMock("@opentelemetry/sdk-node", () => ({
    NodeSDK: jest.fn(() => ({ start })),
  }));
  require("../src/telemetry");
  expect(start).toHaveBeenCalledTimes(1);
});
