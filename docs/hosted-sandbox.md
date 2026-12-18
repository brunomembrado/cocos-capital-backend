# Hosted sandbox

The [Render Blueprint](../render.yaml) defines one free Docker web service. Its public URL stays the same across restarts. Swagger and the read and trading APIs use the same origin. Only the preview gateway listens on the public port. The internal read and trading processes, PostgreSQL, Redis and the simulated venue listen on loopback.

The sandbox loads the Cocos fixture into a fresh PostgreSQL database. The free instance has an ephemeral disk, so the shared sample account resets when the container is replaced or sleeps. The browser may need about a minute for a cold start. See [Render's free limits](https://render.com/docs/free).

## Deploy

Connect the repository to a personal Render workspace and apply the Blueprint with the Free plan. For a manual Docker web service from the public Git URL, use `demo/Dockerfile`, the Free plan, `/health` as the health check and a random `DEMO_WRITE_KEY` of at least 24 characters. Share the key privately with reviewers.

## Try the API

1. Open the service URL and select V1 or V2 in Swagger.
2. Click **Authorize** and enter the shared demo key. Reads are public.
3. To create an open order, try **POST /api/v1/orders**, set a unique `Idempotency-Key` and send this body.

   ```json
   {"ticker":"PAMP","type":"LIMIT","side":"BUY","size":1,"price":10}
   ```

4. Copy the order ID and try **POST /api/v1/orders/{id}/cancel** with another `Idempotency-Key`.
5. Check the order using the corresponding GET operation. V1 cancels immediately. V2 confirms cancellation asynchronously through the simulator.

The write key only grants access to the fixed fixture account and the two allowed write operations. The preview limits the size and rate of writes. The AWS deployment uses its own infrastructure and authentication.
