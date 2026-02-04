import express, { Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const PORT = Number(process.env.PORT ?? "8080");
const APP_ENV = process.env.APP_ENV ?? "development";
const LOG_LEVEL = process.env.LOG_LEVEL ?? "info";
const CSRF_TOKEN = process.env.CSRF_TOKEN ?? "";

const policySchema = z.object({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  tags: z.array(z.string())
});

type Policy = z.infer<typeof policySchema>;

const policiesSchema = z.array(policySchema);

const mcpRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().min(1).max(200),
  params: z.record(z.unknown()).optional()
});

const toolsCallParamsSchema = z.object({
  name: z.enum(["search_policies", "get_policy", "list_policies"]),
  arguments: z.record(z.unknown()).optional(),
  user: z.string().min(1).max(200).optional()
});

const searchArgsSchema = z.object({
  query: z.string().min(1).max(200)
});

const getPolicyArgsSchema = z.object({
  policy_id: z.string().min(1).max(200)
});

const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "1mb" }));

const limiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false
});
app.use(limiter);

app.use((req: Request, res: Response, next: NextFunction) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    const logEntry = {
      level: LOG_LEVEL,
      env: APP_ENV,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Number(durationMs.toFixed(2))
    };
    console.log(JSON.stringify(logEntry));
  });
  next();
});

app.use((req: Request, res: Response, next: NextFunction) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }
  if (!CSRF_TOKEN) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "csrf_missing",
        message: "CSRF_TOKEN is not configured"
      })
    );
    return res.status(500).json({ error: "CSRF protection not configured" });
  }
  const headerToken = req.header("x-csrf-token");
  if (!headerToken || headerToken !== CSRF_TOKEN) {
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "csrf_failed",
        method: req.method,
        path: req.path
      })
    );
    return res.status(403).json({ error: "CSRF token invalid" });
  }
  return next();
});

const policiesPromise: Promise<Policy[]> = (async () => {
  const filePath = resolve(process.cwd(), "data", "policies.json");
  const raw = await readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);
  return policiesSchema.parse(parsed);
})();

const toolDefinitions = [
  {
    name: "search_policies",
    description: "Search policies by query string.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"]
    }
  },
  {
    name: "get_policy",
    description: "Get a policy by ID.",
    input_schema: {
      type: "object",
      properties: { policy_id: { type: "string" } },
      required: ["policy_id"]
    }
  },
  {
    name: "list_policies",
    description: "List all policies.",
    input_schema: {
      type: "object",
      properties: {},
      required: []
    }
  }
];

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).send("ok");
});

app.post("/mcp", async (req: Request, res: Response) => {
  const parseResult = mcpRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32600, message: "Invalid Request" },
      id: null
    });
  }

  const { method, params, id } = parseResult.data;

  try {
    if (method === "tools/list") {
      return res.status(200).json({
        jsonrpc: "2.0",
        result: { tools: toolDefinitions },
        id
      });
    }

    if (method === "tools/call") {
      const toolsParams = toolsCallParamsSchema.safeParse(params ?? {});
      if (!toolsParams.success) {
        return res.status(400).json({
          jsonrpc: "2.0",
          error: { code: -32602, message: "Invalid params" },
          id
        });
      }

      const { name, arguments: args, user } = toolsParams.data;
      const logContext = { tool_name: name, user: user ?? "anonymous" };

      try {
        const policies = await policiesPromise;
        if (name === "search_policies") {
          const searchArgs = searchArgsSchema.parse(args ?? {});
          const query = searchArgs.query.toLowerCase().trim();
          const results = policies
            .filter(
              (policy) =>
                policy.title.toLowerCase().includes(query) ||
                policy.text.toLowerCase().includes(query) ||
                policy.tags.some((tag) => tag.toLowerCase().includes(query))
            )
            .slice(0, 3)
            .map((policy) => ({
              id: policy.id,
              title: policy.title,
              tags: policy.tags
            }));

          console.log(
            JSON.stringify({
              level: "info",
              event: "tool_call",
              ...logContext,
              success: true
            })
          );

          return res.status(200).json({
            jsonrpc: "2.0",
            result: { results },
            id
          });
        }

        if (name === "get_policy") {
          const getArgs = getPolicyArgsSchema.parse(args ?? {});
          const policy = policies.find((item) => item.id === getArgs.policy_id);

          console.log(
            JSON.stringify({
              level: "info",
              event: "tool_call",
              ...logContext,
              success: Boolean(policy)
            })
          );

          if (!policy) {
            return res.status(404).json({
              jsonrpc: "2.0",
              error: { code: -32602, message: "Policy not found" },
              id
            });
          }

          return res.status(200).json({
            jsonrpc: "2.0",
            result: { policy },
            id
          });
        }

        if (name === "list_policies") {
          console.log(
            JSON.stringify({
              level: "info",
              event: "tool_call",
              ...logContext,
              success: true
            })
          );

          const list = policies.map((policy) => ({
            id: policy.id,
            title: policy.title,
            tags: policy.tags
          }));

          return res.status(200).json({
            jsonrpc: "2.0",
            result: { policies: list },
            id
          });
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "tool_call",
            ...logContext,
            success: false,
            message: error instanceof Error ? error.message : "Unknown error"
          })
        );

        return res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal error" },
          id
        });
      }
    }

    return res.status(404).json({
      jsonrpc: "2.0",
      error: { code: -32601, message: "Method not found" },
      id
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "mcp_handler_error",
        message: error instanceof Error ? error.message : "Unknown error"
      })
    );
    return res.status(500).json({
      jsonrpc: "2.0",
      error: { code: -32603, message: "Internal error" },
      id
    });
  }
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(
    JSON.stringify({
      level: "error",
      event: "unhandled_error",
      message: err.message
    })
  );
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(
    JSON.stringify({
      level: "info",
      event: "server_start",
      port: PORT,
      env: APP_ENV
    })
  );
});
