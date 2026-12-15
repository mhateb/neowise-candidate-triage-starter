import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const AI_TIMEOUT_MS = 300;
const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
const INVALID_INPUT = { status: "invalid_input" };
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidAiResult(result) {
  return ALLOWED_TOPICS.has(result?.topic) && isNonEmptyString(result?.draft);
}

async function triage(text) {
  let result;
  try {
    const raw = await classify(text, { signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
    result = JSON.parse(raw);
  } catch {
    return MANUAL_REVIEW;
  }

  if (!isValidAiResult(result)) {
    return MANUAL_REVIEW;
  }
  return { status: "ready", topic: result.topic, draft: result.draft };
}

async function handleTriage(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json(response, 400, INVALID_INPUT);
  }

  if (!isNonEmptyString(body?.text)) {
    return json(response, 400, INVALID_INPUT);
  }
  return json(response, 200, await triage(body.text));
}

export const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1");
