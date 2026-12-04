/**
 * The FAQ corpus parser (roadmap 9, FAQ plan part 3). A client's corpus is
 * split along its own structure, never at a fixed size (plan, "Knowledge
 * (FAQ) design"): document (title, description paragraph, source, as-of
 * date, customer type) > section (the area) > question and answer (one unit,
 * never split). Tables and lists inside an answer stay in it, whole. Every
 * unit carries its breadcrumb (document > section > question) for search.
 */
export interface FaqUnit {
  /** "personal-savings/withdrawals/how-does-a-notice-account-work" */
  id: string;
  documentId: string;
  documentTitle: string;
  /** The document's description paragraph: context for every unit in it. */
  description: string;
  section: string;
  question: string;
  /** The whole answer, tables and lists included, never split. */
  answer: string;
  segment: string;
  source: string;
  asOf: string;
  /** "Saving with {{platform}} > Withdrawals > How does a notice account work?" */
  breadcrumb: string;
}

export interface ParsedDocument {
  units: FaqUnit[];
  /** Problems the setup check reports (part 4); parsing still returns what it could. */
  problems: string[];
}

export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/\{\{\w+\}\}/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function frontMatter(text: string): { fields: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return { fields: {}, body: text };
  const fields = Object.fromEntries(
    match[1]!
      .split("\n")
      .map((line) => /^(\w+):\s*(.*)$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1]!, m[2]!.trim()]),
  );
  return { fields, body: text.slice(match[0].length) };
}

export function parseDocument(documentId: string, text: string): ParsedDocument {
  const problems: string[] = [];
  const { fields, body } = frontMatter(text);
  for (const key of ["segment", "source", "asOf"]) {
    if (!fields[key]) problems.push(`${documentId}: front matter has no ${key}`);
  }
  const lines = body.split("\n");
  const titleIndex = lines.findIndex((line) => line.startsWith("# "));
  if (titleIndex < 0) problems.push(`${documentId}: no "# " title`);
  const documentTitle = titleIndex >= 0 ? lines[titleIndex]!.slice(2).trim() : documentId;

  // The description is the first paragraph after the title, before any section.
  let description = "";
  for (let i = titleIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.startsWith("#")) break;
    if (line.trim() !== "") {
      description = description ? `${description} ${line.trim()}` : line.trim();
    } else if (description) break;
  }
  if (!description) problems.push(`${documentId}: no description paragraph under the title`);

  const units: FaqUnit[] = [];
  let section = "";
  let question: string | null = null;
  let answer: string[] = [];
  const flush = () => {
    if (question === null) return;
    const answerText = answer.join("\n").trim();
    if (!answerText) problems.push(`${documentId}: "${question}" has no answer`);
    if (!section) problems.push(`${documentId}: "${question}" is not under a section`);
    units.push({
      id: `${documentId}/${slug(section)}/${slug(question)}`,
      documentId,
      documentTitle,
      description,
      section,
      question,
      answer: answerText,
      segment: fields.segment ?? "",
      source: fields.source ?? "",
      asOf: fields.asOf ?? "",
      breadcrumb: `${documentTitle} > ${section} > ${question}`,
    });
    question = null;
    answer = [];
  };
  for (const line of lines.slice(titleIndex + 1)) {
    if (line.startsWith("## ")) {
      flush();
      section = line.slice(3).trim();
    } else if (line.startsWith("### ")) {
      flush();
      question = line.slice(4).trim();
    } else if (question !== null) {
      answer.push(line);
    }
  }
  flush();

  const seen = new Set<string>();
  for (const unit of units) {
    if (seen.has(unit.id)) problems.push(`${documentId}: two units share the id ${unit.id}`);
    seen.add(unit.id);
  }
  return { units, problems };
}
