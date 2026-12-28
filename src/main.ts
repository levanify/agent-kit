import { serve } from "@hono/node-server";
import { gateway } from "./server.ts";
serve({
  overrideGlobalObjects: false,
  hostname: process.env.KIT_BIND ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 4600),
  fetch: gateway(process.env),
});
