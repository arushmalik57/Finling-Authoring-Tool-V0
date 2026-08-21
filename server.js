// Finling's Gemini image-generation MCP server
//
// Exposes one tool, generate_image, that Claude can call mid-conversation.
// It sends the prompt to Gemini, gets an image back, and hands it straight to Claude.

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { GoogleGenAI } from "@google/genai";

// --- Config -----------------------------------------------------------
// Set these as environment variables on whatever host you deploy to.
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const SHARED_SECRET = process.env.MCP_SHARED_SECRET; // optional but recommended
// Check Google AI Studio (aistudio.google.com) for the current image-capable
// model name before deploying — this changes as Google ships new versions.
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";

if (!GEMINI_API_KEY) {
  console.error("Missing GEMINI_API_KEY environment variable.");
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

// --- The MCP server and its one tool -----------------------------------
function buildServer() {
  const server = new McpServer({ name: "finling-gemini-images", version: "1.0.0" });

  server.tool(
    "generate_image",
    "Generate a single illustration from a text prompt using Gemini's image model, and return the image directly.",
    {
      prompt: z.string().describe("The complete, ready-to-use image generation prompt."),
    },
    async ({ prompt }) => {
      const response = await ai.models.generateContent({
        model: IMAGE_MODEL,
        contents: prompt,
        config: { responseModalities: ["TEXT", "IMAGE"] },
      });

      const parts = response?.candidates?.[0]?.content?.parts || [];
      const imagePart = parts.find((p) => p.inlineData?.mimeType?.startsWith("image/"));

      if (!imagePart) {
        return {
          isError: true,
          content: [{ type: "text", text: "Gemini didn't return an image for that prompt. Try rephrasing it." }],
        };
      }

      return {
        content: [
          {
            type: "image",
            data: imagePart.inlineData.data, // base64
            mimeType: imagePart.inlineData.mimeType,
          },
        ],
      };
    }
  );

  return server;
}

// --- HTTP wiring (remote/Streamable HTTP transport, required for claude.ai) ---
const app = express();
app.use(express.json());

app.post("/mcp", async (req, res) => {
  // Simple shared-secret check. Claude sends this back as a request header
  // you configure in the "Add custom connector" dialog.
  if (SHARED_SECRET && req.headers["x-api-key"] !== SHARED_SECRET) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
  }
});

app.get("/", (_req, res) => res.send("Finling Gemini image MCP server is running."));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`MCP server listening on port ${PORT}`));
