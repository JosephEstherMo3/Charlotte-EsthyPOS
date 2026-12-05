import { z } from "zod";
import { HttpError, readJson, route } from "@/lib/api";
import { answerBusinessQuestion, getIntelligenceOverview } from "@/lib/services/intelligence";

const MAX_CHAT_CHARS = 32_000;
const MAX_CHAT_BODY_BYTES = 262_144; // 256 KB

export const GET = route({ permission: "ai.view" }, async ({ auth }) => {
  return getIntelligenceOverview(
    auth.business.id,
    auth.settings.timezone,
    auth.settings.defaultLowStockThreshold,
  );
});

const askSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(
      MAX_CHAT_CHARS,
      `Message exceeds the ${MAX_CHAT_CHARS.toLocaleString()}-character limit. Please split it or upload a document in Product Intelligence.`,
    ),
  history: z
    .array(
      z.object({
        sender: z.enum(["user", "esthy"]),
        text: z.string().max(MAX_CHAT_CHARS),
      }),
    )
    .max(40)
    .optional(),
});

export const POST = route({ permission: "ai.view" }, async ({ req, auth }) => {
  const lenHeader = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(lenHeader) && lenHeader > MAX_CHAT_BODY_BYTES) {
    throw new HttpError(
      413,
      "Request payload is too large for chat (max 256 KB). Please upload large files in the Product Intelligence tab.",
    );
  }

  const { question, history } = await readJson(req, askSchema);
  const answer = await answerBusinessQuestion(
    auth.business.id,
    auth.settings.timezone,
    auth.settings.defaultLowStockThreshold,
    auth.settings.currency,
    question,
    history,
  );
  return { answer };
});
