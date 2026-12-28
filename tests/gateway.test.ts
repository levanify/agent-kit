import assert from "node:assert/strict";
import { test } from "node:test";
import { gateway } from "../src/server.ts";
import {
  catalog,
  productNames,
  endpoint,
  products,
  publicTools,
  route,
  productSession,
} from "../src/products.ts";
import { panel } from "../src/views.ts";
import { connectAccess } from "@agent-access/client";
import { serve } from "@hono/node-server";
import { once } from "node:events";

const env = {
  AGENT_ACCESS_ID: "project_front",
  AGENT_ACCESS_SECRET: "development",
  AGENT_ACCESS_URL: "https://access.example.com",
  KIT_ORIGIN: "https://kit.example.com",
  OFFICE_MCP: "https://office.example.com/mcp",
};
test("Only trusted distinct service URLs are allowed", () => {
  for (const url of [
    "https://example.com/mcp?secret=key",
    "https://name:password@example.com/mcp",
    "https://example.com/mcp#x",
    "http://office.example.com/mcp",
    "file:///tmp/mcp",
  ]) {
    assert.throws(() => endpoint(url));
  }
  assert.equal(
    endpoint("http://127.0.0.1:4600/mcp"),
    "http://127.0.0.1:4600/mcp",
  );
  assert.throws(() => gateway({ ...env, OFFICE_MCP: env.KIT_ORIGIN + "/mcp" }));
  assert.throws(() =>
    gateway({ ...env, KIT_ORIGIN: env.KIT_ORIGIN + "/prefix" }),
  );
  assert.throws(() => products({}));
  assert.throws(() => products({ ...env, SITES_MCP: env.OFFICE_MCP }));
});
test("Clients discover one OAuth audience with read and write scopes", async () => {
  const handle = gateway(env);
  const metadata = await handle(
    new Request(env.KIT_ORIGIN + "/.well-known/oauth-protected-resource/mcp"),
  );
  assert.deepEqual(await metadata.json(), {
    authorization_servers: [env.AGENT_ACCESS_URL],
    resource: env.KIT_ORIGIN + "/mcp",
    scopes_supported: ["read", "write"],
    bearer_methods_supported: ["header"],
  });
  const request = (headers?: HeadersInit) =>
    handle(new Request(env.KIT_ORIGIN + "/mcp", { method: "POST", headers }));
  const response = await request();
  assert.equal(response.status, 401);
  assert.match(
    response.headers.get("www-authenticate")!,
    /kit.example.com\/.well-known\/oauth-protected-resource\/mcp/,
  );
  assert.equal(
    (await request({ origin: "https://another.example.com" })).status,
    403,
  );
});
test("Callbacks stay app-only and every advertised name maps to just one product", () => {
  const seen = new Set<string>();
  for (const name of productNames) {
    const product = catalog[name];
    for (const tool of publicTools(
      name,
      product.operations.map((name) => ({
        name,
        inputSchema: { type: "object" },
      })),
    )) {
      assert.ok(!seen.has(tool.name));
      seen.add(tool.name);
      const target = route(tool.name);
      assert.equal(target?.name, name);
      if (tool.name === target?.tool)
        assert.deepEqual(tool._meta?.ui, { visibility: ["app"] });
    }
  }
  for (const name of [
    "search",
    "open",
    "create_site",
    "sites_load_preview",
    "sites_unknown",
    "office_publish_site",
    "office_edit_files",
    "office_unknown",
    "__proto__",
  ])
    assert.equal(route(name), undefined);
  assert.throws(() =>
    publicTools("office", [
      {
        name: "open",
        inputSchema: { type: "object" },
        _meta: { ui: { resourceUri: "ui://agent-sites/view" } },
      },
    ]),
  );
});
test("Panel preferences retain the product's sandbox and private metadata", () => {
  const csp = { connectDomains: [], resourceDomains: [] };
  const view = panel({
    uri: "ui://office/view",
    text: "hello",
    _meta: { private: true, ui: { csp } },
  });
  assert.equal(view.text, "hello");
  assert.equal(view._meta.private, true);
  assert.equal(view._meta.ui.csp, csp);
  assert.equal(view._meta.ui.preferredDisplayMode, "fullscreen");
});
test("A failed product leaves healthy results usable. Product calls receive only the delegated credential", async (t) => {
  const received: (string | null)[] = [];
  const service = serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      received.push(req.headers.get("authorization"));
      if (new URL(req.url).pathname === "/sites")
        return new Response(null, { status: 503 });
      const { method } = (await req.json()) as { method: string };
      const result =
        method === "tools/list"
          ? {
              tools: ["open", "unregistered"].map((name) => ({
                name,
                inputSchema: { type: "object" },
              })),
            }
          : {
              content: [{ type: "text", text: "Edited" }],
              _meta: { private: "panel only" },
            };
      return Response.json({ jsonrpc: "2.0", id: 1, result });
    },
  });
  t.after(() => {
    service.close();
  });
  await once(service, "listening");
  const address = service.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const configured = products({
    OFFICE_MCP: base + "/office",
    SITES_MCP: base + "/sites",
  });
  let denied = false;
  const access = connectAccess(
    {
      url: env.AGENT_ACCESS_URL,
      id: env.AGENT_ACCESS_ID,
      secret: env.AGENT_ACCESS_SECRET,
    },
    {
      fetch: async (url, init) => {
        assert.equal(url, env.AGENT_ACCESS_URL + "/v1/delegate");
        const { token, resource } = JSON.parse(String(init?.body));
        assert.equal(token, "original");
        assert.ok([...configured.values()].includes(resource));
        return denied
          ? Response.json({ error: { code: "forbidden" } }, { status: 403 })
          : Response.json({
              scopes: ["read", "write"],
              personal: false,
              token: "pass-" + new URL(resource).pathname.slice(1),
            });
      },
    },
  );
  const session = productSession(
    access,
    "original",
    configured,
    new AbortController().signal,
  );
  const list = () =>
    session.collect(async (_, p) => (await p.tools()).map((t) => t.name));
  assert.deepEqual(await list(), { partial: true, items: ["open"] });
  const office = await session.connect("office");
  const result = await office!.call("edit", {});
  assert.deepEqual(result._meta, { private: "panel only" });
  assert.deepEqual(received.sort(), [
    "Bearer pass-office",
    "Bearer pass-office",
    "Bearer pass-sites",
  ]);
  denied = true;
  assert.deepEqual(await list(), { partial: false, items: [] });
  assert.equal(await session.connect("office"), undefined);
  assert.equal(received.length, 3);
});

test("Streamed product replies can be split across chunks and include progress", async (t) => {
  const service = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req) => {
      const rpc = (await req.json()) as { method: string };
      const result =
        rpc.method === "tools/list"
          ? {
              tools: ["search", "feed"].map((name) => ({
                name,
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: name === "search" },
              })),
            }
          : { content: [{ type: "text", text: "Résumé 年" }] };
      const body = new TextEncoder().encode(
        'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: ' +
          JSON.stringify({ jsonrpc: "2.0", id: 1, result }) +
          "\n\n",
      );
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of body) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
      );
    },
  });
  t.after(() => {
    service.close();
  });
  await once(service, "listening");
  const address = service.address();
  assert.ok(address && typeof address === "object");
  const access = connectAccess(
    {
      url: env.AGENT_ACCESS_URL,
      id: env.AGENT_ACCESS_ID,
      secret: env.AGENT_ACCESS_SECRET,
    },
    {
      fetch: async () =>
        Response.json({ token: "pass", scopes: ["read"], personal: false }),
    },
  );
  const configured = products({
    BRAIN_MCP: "http://127.0.0.1:" + address.port + "/mcp",
  });
  const session = productSession(
    access,
    "token",
    configured,
    new AbortController().signal,
  );
  const brain = await session.connect("brain");
  assert.ok(brain);
  assert.deepEqual(
    (await brain.tools()).map((t) => t.name),
    ["search"],
  );
  const answer = await brain.call("search", {});
  assert.deepEqual(answer.content, [{ type: "text", text: "Résumé 年" }]);
  assert.deepEqual(answer._meta, { kit: { writable: false } });
});

test("A work grant cannot open Memory. A draft-only installation refuses publication", async () => {
  const access = connectAccess(
    {
      url: env.AGENT_ACCESS_URL,
      id: env.AGENT_ACCESS_ID,
      secret: env.AGENT_ACCESS_SECRET,
    },
    {
      fetch: async () =>
        Response.json({
          token: "pass",
          scopes: ["read", "write", "publish"],
          personal: false,
        }),
    },
  );
  const configured = products({
    MEMORY_MCP: "https://memory.example.com/mcp",
    SITES_MCP: "https://sites.example.com/mcp",
  });
  const session = productSession(
    access,
    "token",
    configured,
    new AbortController().signal,
  );
  assert.equal(await session.connect("memory"), undefined);
  const sites = await session.connect("sites");
  assert.ok(sites);
  assert.equal(
    (
      await sites.call("publish_site", {
        site: "reviewed",
        version: 1,
        expected_draft: 1,
        expected_live: null,
      })
    ).isError,
    true,
  );
});
