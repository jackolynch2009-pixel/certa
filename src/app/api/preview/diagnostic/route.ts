import { NextRequest, NextResponse } from "next/server";
import { AnthropicLlmClient } from "@/server/llm/client";

export const runtime = "nodejs";
export const maxDuration = 30;

const MODEL = "claude-haiku-4-5-20251001";
const MAX_TOPIC_LENGTH = 500;
const MAX_CONTEXT_LENGTH = 8000;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 10;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

// In-memory rate limit store. Resets on cold start / redeploy, which is fine
// for a best-effort preview-endpoint limiter.
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

function getClientIp(request: NextRequest): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    return forwardedFor.split(",")[0].trim();
  }
  return "unknown";
}

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = rateLimitStore.get(ip);

  if (!entry || now > entry.resetAt) {
    rateLimitStore.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }

  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return true;
  }

  entry.count += 1;
  return false;
}

interface DiagnosticRequestBody {
  topic: string;
  context?: string;
}

function parseBody(body: unknown): DiagnosticRequestBody | null {
  if (typeof body !== "object" || body === null) return null;

  const { topic, context } = body as Record<string, unknown>;

  if (typeof topic !== "string" || topic.trim().length === 0 || topic.length > MAX_TOPIC_LENGTH) {
    return null;
  }

  if (context !== undefined) {
    if (typeof context !== "string" || context.length > MAX_CONTEXT_LENGTH) {
      return null;
    }
  }

  return { topic: topic.trim(), context: context?.trim() || undefined };
}

function stripMarkdownFences(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}

interface CoursePreview {
  topic: string;
  tagline: string;
  modules: {
    title: string;
    description: string;
    duration: string;
    difficulty: "foundational" | "intermediate" | "advanced";
  }[];
  prerequisites: string[];
  outcomes: string[];
}

function buildPrompt(topic: string, context?: string): string {
  const contextSection = context
    ? `\n\nThe visitor also attached the following notes/syllabus for extra context. Use it to tailor the course, but do not simply copy it:\n"""\n${context}\n"""`
    : "";

  return `You are designing a preview of an online course for the topic: "${topic}".${contextSection}

Return ONLY a single JSON object (no markdown fences, no commentary) with exactly this shape:

{
  "topic": string,          // clean, well-formatted course title
  "tagline": string,        // 1 sentence: who this course is for and what they'll achieve
  "modules": [              // 5-6 modules, in learning order
    {
      "title": string,
      "description": string,
      "duration": string,   // e.g. "45 min" or "1.5 hours"
      "difficulty": "foundational" | "intermediate" | "advanced"
    }
  ],
  "prerequisites": string[], // 2-3 things a learner should already know
  "outcomes": string[]       // 3-4 concrete skills the learner will gain
}`;
}

function withCors(response: NextResponse): NextResponse {
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    response.headers.set(key, value);
  }
  return response;
}

export async function OPTIONS(): Promise<NextResponse> {
  return withCors(new NextResponse(null, { status: 204 }));
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ip = getClientIp(request);

  if (isRateLimited(ip)) {
    return withCors(
      NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 })
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return withCors(NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }));
  }

  const body = parseBody(rawBody);
  if (!body) {
    return withCors(
      NextResponse.json(
        {
          error:
            "Invalid request. 'topic' is required (max 500 chars); 'context' is optional (max 8000 chars).",
        },
        { status: 400 }
      )
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return withCors(
      NextResponse.json({ error: "Preview service is temporarily unavailable." }, { status: 503 })
    );
  }

  const client = new AnthropicLlmClient(apiKey);

  let raw: string;
  try {
    raw = await client.complete({
      model: MODEL,
      messages: [{ role: "user", content: buildPrompt(body.topic, body.context) }],
      maxTokens: 2048,
    });
  } catch {
    return withCors(
      NextResponse.json({ error: "Failed to generate course preview." }, { status: 502 })
    );
  }

  let preview: CoursePreview;
  try {
    preview = JSON.parse(stripMarkdownFences(raw));
  } catch {
    return withCors(
      NextResponse.json({ error: "Failed to generate course preview." }, { status: 502 })
    );
  }

  return withCors(NextResponse.json(preview, { status: 200 }));
}
