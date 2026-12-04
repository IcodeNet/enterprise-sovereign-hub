/**
 * Customers who need a person, not an answer (roadmap 13). Three kinds, in
 * order of urgency, the most urgent winning when several match:
 * - urgent_risk: words about ending one's life or self-harm. The reply
 *   signposts help that is open now, as well as a person from the team.
 * - vulnerability: circumstances that make a customer more likely to be
 *   harmed by a poor answer (bereavement, serious illness, losing a job,
 *   struggling with money, a scam, someone acting for them).
 * - complaint: the customer says something went wrong and wants it put
 *   right. A complaint is recognised whatever words are used, so the list is
 *   broad; a false match only means a person reads it.
 * Patterns, not a model: every match names its cue in the trace, and a miss
 * is a dataset row to add. Matched on lower-case text with spaces collapsed.
 */
export type CareKind = "urgent_risk" | "vulnerability" | "complaint";

export interface CareSignal {
  kind: CareKind;
  /** The words that matched, for the trace and the person who picks it up. */
  cue: string;
}

const RULES: Array<{ kind: CareKind; pattern: RegExp }> = [
  {
    kind: "urgent_risk",
    pattern:
      /\b(kill (?:my ?self|me)|end (?:my|it all)|suicid\w*|self[- ]harm\w*|(?:don'?t|do not) want to (?:live|be here)|want to die|hurt myself)\b/,
  },
  {
    kind: "vulnerability",
    pattern:
      /\b(passed away|has died|have died|died (?:last|this|in)|bereave\w*|funeral|widow\w*|diagnosed|terminal(?:ly)?|cancer|in hospital|lost my job|made redundant|redundancy|unemployed|struggling (?:to pay|with (?:money|bills|debt))|can'?t (?:pay|afford) (?:my|the)|in debt|arrears|bailiffs?|been scammed|scammer|fraudster|someone (?:took|stole) (?:my )?money|power of attorney|can'?t cope|carer for|dementia)\b/,
  },
  {
    kind: "complaint",
    pattern:
      /\b(complain\w*|complaint|unacceptable|disgusted|appalled|ombudsman|escalate (?:this|my)|speak to (?:a|your) manager|not happy with (?:the|your) service|you (?:lost|took) my money|want my money back)\b/,
  },
];

export function detectCareSignal(message: string): CareSignal | null {
  const text = message.toLowerCase().replace(/\s+/g, " ");
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (match) return { kind: rule.kind, cue: match[0] };
  }
  return null;
}
