import { z } from "zod";
import { HttpError, readJson, route } from "@/lib/api";
import {
  extractProductsFromUpload,
  generateProductsFromPrompt,
} from "@/lib/services/product-intelligence";

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB upload limit

const promptSchema = z.object({
  prompt: z.string().trim().min(2, "Enter a product generation instruction").max(32_000),
});

export const POST = route({ permission: "products.manage" }, async ({ req, auth }) => {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();

  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new HttpError(400, "Please select a file to upload.");
    }
    if (file.size === 0) {
      throw new HttpError(400, "The uploaded file is empty.");
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "File exceeds the 12 MB upload limit.");
    }

    const buf = Buffer.from(await file.arrayBuffer());
    try {
      const result = await extractProductsFromUpload(auth.business.id, file.name, buf);
      return result;
    } catch (err) {
      throw new HttpError(422, err instanceof Error ? err.message : "Unable to process uploaded file.");
    }
  }

  const { prompt } = await readJson(req, promptSchema);
  return generateProductsFromPrompt(auth.business.id, prompt);
});
