export function translationProse(value: string): string {
  if (isLibraryMetadata(value)) return "";
  const withoutCode = value.replace(/(`+)[\s\S]*?\1/g, "").replace(/\$[^$\n]+\$/g, "");
  // Standalone links are references, even when their labels contain many letters.
  const links = /!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)|\[\[[^\]]+\]\]|<https?:\/\/[^>]+>/g;
  const outsideLinks = withoutCode.replace(links, "").replace(/https?:\/\/\S+/g, "");
  if (!/\p{L}/u.test(outsideLinks)) return "";
  return withoutCode
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target: string, label?: string) => label ?? target)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[*_~]/g, "")
    .trim();
}

const OTHER_SCRIPT = /[\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff]/;
/** A real foreign sentence: four or more space-separated Latin words. A comma list like
 * `xi1,xi2,...,xin` or a three-word term plus a trailing acronym is not a sentence. */
const LATIN_SENTENCE = /(?:[A-Za-z]+(?:[''-][A-Za-z]+)*\s+){3,}[A-Za-z]+(?:[''-][A-Za-z]+)*/;

/**
 * Chinese prose with only scattered Latin terms (PSO、fitness value、Ant Colony Optimization)
 * is skipped locally. Anything we cannot classify confidently — a real foreign sentence,
 * another script, or a short foreign label — still goes to the model.
 */
export function isConfidentChinese(prose: string): boolean {
  if (!/[\u4e00-\u9fff]/.test(prose) || OTHER_SCRIPT.test(prose)) return false;
  // `（Artificial Bee Colony Algorithm，简称 ABC）` is a term gloss, not a sentence to translate.
  const withoutGlosses = prose.replace(/（[^（）]*[A-Za-z][^（）]*）|\([^()]*[A-Za-z][^()]*\)/g, "");
  return !LATIN_SENTENCE.test(withoutGlosses);
}

function isLibraryMetadata(value: string): boolean {
  if (/[\r\n]/.test(value)) return false;
  const fields = value.replace(/\*\*|__/g, "").split(/\s+[—–]\s+|[｜|]/).map((field) => field.trim());
  return fields.length >= 3 && Boolean(fields[0]) && fields.slice(1).every((field) =>
    /^`[^`]+`$/.test(field)
      || /^(?:GitHub\s+)?Stars?\s*:?\s*[\d,.]+[kKmM]?$/i.test(field)
      || /^v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/.test(field)
      || /^(?:MIT|ISC|Apache-\d+(?:\.\d+)*|BSD-\d-Clause|(?:A?GPL|LGPL|MPL)-\d+(?:\.\d+)*(?:-(?:only|or-later))?)$/.test(field)
  );
}
