// Runs the full analysis and writes a pending proposal. It does not touch Notion or Gmail.
// Approval happens in the app (npm start), where each MCP action is confirmed separately.
import { loadConfig } from "../src/config.mjs";
import { createLlmClient } from "../src/llm.mjs";
import { runPipeline } from "../src/pipeline.mjs";

const config = loadConfig();
const llm = createLlmClient(config.openai);
const { proposal, analysis } = await runPipeline({ config, llm, log: (line) => console.log(`- ${line}`) });

console.log("");
console.log(`Reviews analysed: ${analysis.corpus.total} (App Store ${analysis.corpus.appStore}, Google Play ${analysis.corpus.playStore})`);
console.log(`Top themes: ${proposal.topThemes.map((theme) => theme.name).join(" | ")}`);
console.log(`Fee issue: ${proposal.feeIssue.label} (${proposal.feeIssue.confusion} confusion reviews)`);
console.log(`Pulse: ${analysis.pulseWords} words. Explainer: ${proposal.feeExplainer.bullets.length} bullets.`);
console.log(`Proposal ${proposal.id} is pending. Nothing has been sent to Notion or Gmail.`);
console.log(`Approve or reject the MCP actions at http://127.0.0.1:${config.port} after running "npm start".`);
