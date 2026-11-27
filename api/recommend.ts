import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRecommend } from "../dist/src/api/handlers.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await handleRecommend(req, res);
}
