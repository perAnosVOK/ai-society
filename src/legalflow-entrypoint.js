import { WorkerEntrypoint } from "cloudflare:workers";
import { checkProviders, draftWorkflow } from "./legalflow-ai.js";

// Only reachable through a named Cloudflare service binding, not the public HTTP handler.
export class LegalFlowAI extends WorkerEntrypoint {
  async availability() { return checkProviders(this.env); }
  async draft(topic) { return draftWorkflow(this.env,topic); }
}
