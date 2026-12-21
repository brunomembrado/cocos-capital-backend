import { dispatchNext } from "../src/application/execution-saga";
import type { VenueRequest } from "../src/application/venue";

const request: VenueRequest = {
  key: "de42efbc-3e85-410e-a1b8-23ea07eb7761",
  order: {
    id: 7,
    side: "BUY",
    type: "LIMIT",
    price: "10",
    size: 4,
    filled: 0,
    status: "PENDING",
  },
  close: "12",
};

test("an idle worker never contacts the venue", async () => {
  const execute = jest.fn();
  await dispatchNext(
    { claim: async () => undefined, record: jest.fn() },
    { execute },
  );
  expect(execute).not.toHaveBeenCalled();
});

test("a timeout keeps the command pending, a confirmed no-match retires it", async () => {
  const commands = { claim: async () => request, record: jest.fn() };
  const execute = jest
    .fn()
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce(null);
  await expect(dispatchNext(commands, { execute })).rejects.toThrow("timeout");
  expect(commands.record).not.toHaveBeenCalled();
  await dispatchNext(commands, { execute });
  expect(commands.record).toHaveBeenCalledWith(request, null);
});
