import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const running = new Set();

const assertId = (id) => {
  if (!SAFE_ID.test(id ?? "")) throw new HttpError(400, "Invalid proposal id");
  return id;
};

export async function saveProposal(outputsDir, proposal) {
  const folder = path.join(outputsDir, "proposals");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, `${assertId(proposal.id)}.json`), `${JSON.stringify(proposal, null, 2)}\n`);
}

export async function setLatest(outputsDir, id) {
  await mkdir(outputsDir, { recursive: true });
  await writeFile(path.join(outputsDir, "latest-proposal-id.txt"), `${assertId(id)}\n`);
}

export async function loadProposal(outputsDir, id) {
  let proposalId = id;
  if (!proposalId) {
    try {
      proposalId = (await readFile(path.join(outputsDir, "latest-proposal-id.txt"), "utf8")).trim();
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  try {
    return JSON.parse(await readFile(path.join(outputsDir, "proposals", `${assertId(proposalId)}.json`), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function audit(outputsDir, event) {
  await mkdir(outputsDir, { recursive: true });
  await appendFile(path.join(outputsDir, "approval-log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

export async function readAudit(outputsDir, limit = 50) {
  try {
    const lines = (await readFile(path.join(outputsDir, "approval-log.jsonl"), "utf8")).trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

// Nothing reaches an MCP server unless a person chooses an action and approves it here.
export async function decideProposal({ outputsDir, proposalId, decision, actionIds, actor = "local-user", execute }) {
  if (decision !== "approve" && decision !== "reject") throw new HttpError(400, "decision must be approve or reject");
  if (!Array.isArray(actionIds) || actionIds.length === 0) throw new HttpError(400, "Choose at least one action");
  if (running.has(proposalId)) throw new HttpError(409, "This proposal is already being processed");

  running.add(proposalId);
  try {
    const proposal = await loadProposal(outputsDir, proposalId);
    if (!proposal) throw new HttpError(404, "Proposal not found");
    const chosen = proposal.actions.filter((action) => actionIds.includes(action.id));
    if (chosen.length === 0) throw new HttpError(400, "No matching actions on this proposal");

    for (const action of chosen) {
      if (action.status !== "pending") continue;
      const at = new Date().toISOString();
      if (decision === "reject") {
        action.status = "rejected";
        action.decidedBy = actor;
        action.decidedAt = at;
        await audit(outputsDir, { event: "rejected", proposalId, actionId: action.id, actor, tool: `${action.server}.${action.tool}` });
        continue;
      }
      action.status = "running";
      action.decidedBy = actor;
      action.decidedAt = at;
      await saveProposal(outputsDir, proposal);
      await audit(outputsDir, { event: "approved", proposalId, actionId: action.id, actor, tool: `${action.server}.${action.tool}` });
      try {
        action.result = await execute(action);
        action.status = "done";
        await audit(outputsDir, { event: "executed", proposalId, actionId: action.id, actor });
      } catch (error) {
        action.status = "failed";
        action.error = error.message;
        await audit(outputsDir, { event: "failed", proposalId, actionId: action.id, actor, error: error.message });
      }
      await saveProposal(outputsDir, proposal);
    }

    const settled = proposal.actions.every((action) => !["pending", "running"].includes(action.status));
    proposal.status = settled ? "closed" : "pending";
    await saveProposal(outputsDir, proposal);
    return proposal;
  } finally {
    running.delete(proposalId);
  }
}
