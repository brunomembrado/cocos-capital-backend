import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
@Module({})
class App {}
async function main() {
  const app = await NestFactory.create(App, new FastifyAdapter());
  await app.listen(3000, "0.0.0.0");
}
void main();
