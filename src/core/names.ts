// ── Validation ──────────────────────────────────────────────

export const isValidName = (name: string): boolean => name.length > 0 && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);

// ── Generation ──────────────────────────────────────────────

export const toCamelCase = (str: string): string => {
  const words = str.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (words.length === 0) return "";
  const result = words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join("");
  return /^[0-9]/.test(result) ? `_${result}` : result;
};

export const generateUniqueName = (source: string, existingNames: Set<string>): string => {
  let base = toCamelCase(source);
  if (!base) base = source.replace(/[^a-zA-Z0-9_]/g, "");
  if (!base) return "";

  if (!existingNames.has(base)) return base;
  let i = 2;
  while (existingNames.has(`${base}${i}`)) i++;
  return `${base}${i}`;
};
