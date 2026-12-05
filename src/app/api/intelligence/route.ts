import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { answerBusinessQuestion, getIntelligenceOverview } from "@/lib/services/intelligence";

export const GET = route({ permission: "ai.view" }, async ({ auth }) => {
  return getIntelligenceOverview(
    auth.business.id,
    auth.settings.timezone,
    auth.settings.defaultLowStockThreshold,
  );
});

const askSchema = z.object({
  question: z.string().trim().min(1, "Question is required").max(500),
});

export const POST = route({ permission: "ai.view" }, async ({ req, auth }) => {
  const { question } = await readJson(req, askSchema);
  const answer = await answerBusinessQuestion(
    auth.business.id,
    auth.settings.timezone,
    auth.settings.defaultLowStockThreshold,
    auth.settings.currency,
    question,
  );
  return { answer };
});
