/**
 * The McpServer our tools are registered on (tools.ts), with what a read-only connection (access.ts) and steering
 * (steering.ts) need and the SDK's public API doesn't hand out: every tool as it was registered (the SDK's own
 * RegisteredTool: annotations, input schema, enabled), and a way to wrap the tools/list and tools/call handlers.
 *
 * McpServer installs those two handlers through its Server's public `setRequestHandler` when the first tool is
 * registered; this server takes them there and answers both through a handler it can wrap. No private field of the SDK
 * is read, so an SDK update can't quietly turn these checks off: if the handlers stop arriving this way, `wrapTools`
 * throws and no server is built (the tests in steering.test.ts and setup-tools.test.ts pin what each wrapper does).
 */
import { McpServer, type RegisteredTool, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema, ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

export type Handler = (request: unknown, extra: unknown) => Promise<unknown>;
type Method = "tools/list" | "tools/call";

/** A request schema's method name (`tools/list`...), read from its zod shape as the SDK itself does. */
const methodOf = (schema: unknown) => (schema as { shape?: { method?: { value?: unknown } } }).shape?.method?.value;

export class ToolServer extends McpServer {
  /** Every tool registered on this server, by name, in the order registered. */
  readonly tools = new Map<string, RegisteredTool>();
  /** Called with each tool's name once it is registered: buildServer places a build's own tools after the one they name. */
  onRegistered?: (name: string) => void;
  readonly #handlers: Partial<Record<Method, Handler>> = {};

  constructor(...args: ConstructorParameters<typeof McpServer>) {
    super(...args);
    const set = this.server.setRequestHandler.bind(this.server) as (schema: unknown, handler: Handler) => void;
    this.server.setRequestHandler = ((schema: unknown, handler: Handler) => {
      const method = methodOf(schema);
      if (method !== "tools/list" && method !== "tools/call") return set(schema, handler);
      this.#handlers[method] = handler;
      return set(schema, (request, extra) => this.#handlers[method]!(request, extra));
    }) as McpServer["server"]["setRequestHandler"];
  }

  override registerTool<OutputArgs extends ZodRawShapeCompat | AnySchema, InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined>(
    name: string,
    config: { title?: string; description?: string; inputSchema?: InputArgs; outputSchema?: OutputArgs; annotations?: ToolAnnotations; _meta?: Record<string, unknown> },
    cb: ToolCallback<InputArgs>,
  ): RegisteredTool {
    // the title at the top (MCP 2025-06-18) and in the annotations (2025-03-26), so every client and the directory see it
    const annotations = config.title && !config.annotations?.title ? { ...config.annotations, title: config.title } : config.annotations;
    const tool = super.registerTool(name, { ...config, annotations }, cb);
    this.tools.set(name, tool);
    this.onRegistered?.(name);
    return tool;
  }

  /** Wraps the tools/list or tools/call handler: `wrap` is given the one in place and returns the one that answers from now on. */
  wrapTools(method: Method, wrap: (inner: Handler) => Handler) {
    const inner = this.#handlers[method];
    if (!inner) throw new Error(`mcp: no ${method} handler to wrap`);
    this.#handlers[method] = wrap(inner);
  }
}
