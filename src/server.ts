import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import {
  connectAccess,
  createAgents,
  readAccessSettings,
} from "@agent-access/client";
import { z } from "zod";
import {
  catalog,
  productNames,
  endpoint,
  products,
  productSession,
  publicTools,
  recent,
  route,
  type Session,
} from "./products.ts";
import { home, homeView, homeTool, panel } from "./views.ts";

function missing(): never {
  throw new McpError(
    ErrorCode.InvalidParams,
    "Unavailable or not shared with this connection",
  );
}
function createServer(session: Session) {
  const server = new Server(
    { name: "agent-kit", version: "0.1.0-beta.1" },
    {
      capabilities: { tools: {}, resources: {} },
      instructions:
        "Use kit_home to resume shared work. Each product tool starts with office_, sites_, tables_, whiteboard_, brain_ or memory_. Use these prefixes for names in tool descriptions. To display a base, board, source or personal memory use tables_read_base, whiteboard_read_board, brain_open or memory_recall. Use memory only on explicit request. Never copy private facts into shared work without approval. Use office_fetch with what history or sites_get_site for context. Read current contents before editing. Preserve native change IDs on retries. Show results with office_open or sites_preview_site. Never automatically overwrite a conflict or publish a draft.",
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { items, partial } = await session.collect(async (name, p) =>
      publicTools(name, await p.tools()),
    );
    return { tools: [homeTool, ...items], _meta: { partial } };
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const { items, partial } = await session.collect((_, p) => p.resources());
    return { resources: [home, ...items], _meta: { partial } };
  });
  server.setRequestHandler(
    ReadResourceRequestSchema,
    async ({ params: { uri } }) => {
      if (uri === home.uri) return { contents: [homeView] };
      for (const product of productNames) {
        if (!uri.startsWith(catalog[product].prefix)) continue;
        const service = await session.connect(product);
        if (!service) return missing();
        const { contents } = await service.read(uri);
        if (contents.some((c) => c.uri !== uri)) return missing();
        return { contents: contents.map(panel) };
      }
      return missing();
    },
  );
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments ?? {};
    if (params.name === "kit_home") {
      const { query } = z
        .strictObject({ query: z.string().max(500).default("") })
        .parse(args);
      const summary = await recent(session, query);
      return {
        content: [{ type: "text", text: JSON.stringify(summary) }],
        structuredContent: summary,
      };
    }
    const target = route(params.name);
    if (!target) return missing();
    const service = await session.connect(target.name);
    if (!service) return missing();
    try {
      return await service.call(target.tool, args);
    } catch {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Product did not confirm the result. Check current history before retrying. Reuse the original change ID.",
          },
        ],
      };
    }
  });
  return server;
}
export function gateway(env: NodeJS.ProcessEnv) {
  const settings = readAccessSettings(env);
  if (!settings) throw Error("Register Kit with Agent Access first");
  endpoint(settings.url + "/");
  const resource = endpoint((env.KIT_ORIGIN ?? "") + "/mcp");
  if (
    new URL(resource).origin !== env.KIT_ORIGIN ||
    new URL(settings.url).origin !== settings.url
  )
    throw Error("Kit and Access require origins without paths");
  const configured = products(env);
  if ([...configured.values()].includes(resource))
    throw Error("Recursive product address");
  const access = connectAccess(settings);
  const agents = createAgents({
    access,
    resource,
    scopes:
      env.KIT_SITES_PUBLISH === "1"
        ? ["read", "write", "publish"]
        : ["read", "write"],
  });
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return Response.json({ ok: true });
    const metadata = agents.metadata(req);
    if (metadata && req.method === "GET") return metadata;
    if (url.pathname !== "/mcp") return new Response(null, { status: 404 });
    const origin = req.headers.get("origin");
    if (origin && origin !== env.KIT_ORIGIN)
      return new Response(null, { status: 403 });
    try {
      const who = await agents.who(req);
      if (!("agent" in who)) return who;
      if (!who.organization || !who.scopes.includes("read"))
        return new Response(null, { status: 403 });
      if (req.method !== "POST")
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const token = req.headers
        .get("authorization")!
        .replace(/^Bearer\s+/i, "");
      const server = createServer(
        productSession(
          access,
          token,
          configured,
          req.signal,
          env.KIT_SITES_PUBLISH === "1",
        ),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      try {
        return await transport.handleRequest(req);
      } finally {
        await server.close();
      }
    } catch {
      return Response.json({ error: "Service unavailable" }, { status: 503 });
    }
  };
}
