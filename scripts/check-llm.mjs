// Small live check: confirms the configured provider can embed and return JSON.
// It sends one short embedding request and one short chat request.
import { loadConfig } from "../src/config.mjs";
import { createLlmClient } from "../src/llm.mjs";

const config = loadConfig();
const llm = createLlmClient(config.openai);

console.log(`Provider: ${config.openai.provider} (${llm.baseUrl})`);
console.log(`Chat model: ${llm.chatModel}`);
console.log(
  `Embedding model: ${llm.embeddingModel}${config.openai.embeddingDimensions ? ` (${config.openai.embeddingDimensions} dimensions)` : ""}`,
);

try {
  const reply = await llm.json({
    task: "connection_test",
    system: "Return JSON only.",
    user: 'Reply with {"ok": true}.',
  });
  console.log(`Chat JSON: ok (${JSON.stringify(reply)})`);

  const [vector] = await llm.embed(["connection test"]);
  console.log(`Embeddings: ok (${vector.length} dimensions)`);
} catch (error) {
  console.error(`Check failed: ${error.message}`);
  process.exitCode = 1;
}
