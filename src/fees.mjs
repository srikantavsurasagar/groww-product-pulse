import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const FEE_CATEGORY_LABELS = {
  trade_charges: "Trade charges on buy and sell orders",
  withdrawal_or_transfer_fees: "Withdrawal, transfer or payment fees",
  penalty_or_square_off: "Penalty, auto square-off or shortfall charges",
  margin_or_mtf_charges: "Margin, MTF or delayed-payment charges",
  subscription_or_api_fee: "Subscription or API charges",
  other_fee: "Other fees or charges",
  no_fee: "No fee mentioned",
};

const FEE_CATEGORIES = Object.keys(FEE_CATEGORY_LABELS);
const COMPLAINT_TYPES = ["price_too_high", "unclear_or_hidden", "unexpected_deduction", "none"];
const CONFUSION_TYPES = new Set(["unclear_or_hidden", "unexpected_deduction"]);

const FEE_SYSTEM = `You classify app-review text about fees and charges for a product team. For each review return one fee_category and one complaint_type.

fee_category: choose a category only when the review names or clearly describes a specific fee or charge. If the review only makes a vague allegation about money being stolen, blocked, debited, cut or "deducted" without naming a charge, use no_fee.
- trade_charges: brokerage, DP charges, STT, GST, exchange or SEBI/regulatory levies, stamp duty, pledge/unpledge or call-and-trade charges on trades or holdings.
- withdrawal_or_transfer_fees: charges or GST on withdrawals, transfers or payments.
- penalty_or_square_off: penalties, auto square-off, shortfall or cash-margin charges.
- margin_or_mtf_charges: MTF interest, margin or delayed-payment charges.
- subscription_or_api_fee: subscription, plan or API charges.
- other_fee: a named fee that fits none of the above (for example account or AMC charges). Do not use other_fee for generic "hidden charges" or vague money complaints.
- no_fee: no named fee or charge, including vague theft, fraud or "money deducted" allegations.

complaint_type: only when a fee_category was assigned; otherwise use none.
- unclear_or_hidden: the reviewer says a charge is hidden, not shown, not explained or confusing, or that they did not know about it.
- unexpected_deduction: the reviewer names a charge and is surprised money was taken as that charge.
- price_too_high: the reviewer only says a charge is high or too much.
- none: no complaint about a charge.

Return JSON: {"results": [{"review_id": "...", "fee_category": "...", "complaint_type": "..."}]} with one entry for every review_id you were given.`;

async function readCachedResponse(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

export const KEYWORDS = {
  feeMention: /charg|fee|brokerage|brokrage|brokereg|\bgst\b|deduct|\bcut\b|penalt|\btax|\bstt\b/i,
  confusionCue:
    /hidden|not (clearly )?(shown|displayed|explained|clarif|mention|showing|show)|clarif|confus|unclear|not clear|don'?t (know|understand)|didn'?t know|surpris|unexpected|without (my|prior|notice)|overall charges|not beginner|check (the )?contract note/i,
};

export function keywordCheck(reviews) {
  const text = (review) => `${review.title} ${review.text}`;
  const feeMentions = reviews.filter((review) => KEYWORDS.feeMention.test(text(review)));
  const withCue = feeMentions.filter((review) => KEYWORDS.confusionCue.test(text(review)));
  return { reviews: reviews.length, feeMentions: feeMentions.length, feeMentionsWithConfusionCue: withCue.length };
}

export async function classifyFeeMentions({ reviews, llm, batchSize = 40, cacheDir = null }) {
  const decided = new Map();
  if (cacheDir) await mkdir(path.join(cacheDir, "fees"), { recursive: true });
  for (let start = 0; start < reviews.length; start += batchSize) {
    const batch = reviews.slice(start, start + batchSize);
    const user = JSON.stringify({ reviews: batch.map((review) => ({ review_id: review.id, text: review.text.slice(0, 500) })) });
    const cacheFile = cacheDir
      ? path.join(
          cacheDir,
          "fees",
          `${createHash("sha256").update(`${FEE_SYSTEM}\u0000${llm.chatModel ?? "unknown"}\u0000${user}`).digest("hex")}.json`,
        )
      : null;
    let response = cacheFile ? await readCachedResponse(cacheFile) : null;
    if (!response) {
      response = await llm.json({ task: "fee_classify", system: FEE_SYSTEM, user });
      if (cacheFile) await writeFile(cacheFile, JSON.stringify(response));
    }
    for (const item of response.results ?? []) {
      decided.set(String(item.review_id), {
        fee_category: FEE_CATEGORIES.includes(item.fee_category) ? item.fee_category : "other_fee",
        complaint_type: COMPLAINT_TYPES.includes(item.complaint_type) ? item.complaint_type : "none",
      });
    }
  }
  return reviews.map((review) => ({
    id: review.id,
    date: review.date,
    ...(decided.get(review.id) ?? { fee_category: "no_fee", complaint_type: "none" }),
  }));
}

export function summarizeFees(classified, { recurringMinimum = 3, windowMidpoint }) {
  const byCategory = new Map();
  for (const row of classified) {
    if (row.fee_category === "no_fee") continue;
    if (!byCategory.has(row.fee_category)) {
      byCategory.set(row.fee_category, {
        category: row.fee_category,
        label: FEE_CATEGORY_LABELS[row.fee_category],
        mentions: 0,
        priceComplaints: 0,
        confusion: 0,
        earlierConfusion: 0,
        recentConfusion: 0,
        evidenceIds: [],
      });
    }
    const entry = byCategory.get(row.fee_category);
    entry.mentions += 1;
    if (row.complaint_type === "price_too_high") entry.priceComplaints += 1;
    if (CONFUSION_TYPES.has(row.complaint_type)) {
      entry.confusion += 1;
      entry.evidenceIds.push(row.id);
      if (row.date < windowMidpoint) entry.earlierConfusion += 1;
      else entry.recentConfusion += 1;
    }
  }
  const ranked = [...byCategory.values()].sort((a, b) => b.confusion - a.confusion || b.mentions - a.mentions);
  const top = ranked[0] ?? null;
  return {
    ranked,
    identified: top && top.confusion >= recurringMinimum ? top : null,
    totalMentions: ranked.reduce((sum, entry) => sum + entry.mentions, 0),
    totalConfusion: ranked.reduce((sum, entry) => sum + entry.confusion, 0),
  };
}
