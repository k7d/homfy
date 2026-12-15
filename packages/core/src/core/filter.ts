/**
 * Filter utilities shared between server and CLI.
 */

const formatValue = (value: unknown): string => {
  if (value === null || value === undefined) return "unknown";
  return String(value);
};

/**
 * Parse a filter string into a path pattern and an optional value.
 * "path=value" → { path: "path", value: "value" }
 * "path"       → { path: "path", value: undefined }
 */
export const parseFilter = (filter: string): { path: string; value: string | undefined } => {
  const eqIndex = filter.indexOf("=");
  if (eqIndex === -1) return { path: filter, value: undefined };
  return { path: filter.slice(0, eqIndex), value: filter.slice(eqIndex + 1) };
};

/**
 * Check whether a property value matches a filter value string.
 * Compares the stringified property value against the filter value.
 */
export const matchesValue = (propValue: unknown, filterValue: string): boolean => {
  return formatValue(propValue) === filterValue;
};

/**
 * Check whether a dot-separated path matches a filter.
 *
 * Without wildcards (`*`), the filter is split by `.` and matched as
 * whole-word components against a contiguous subsequence of the path.
 *   e.g. "test" matches "test.a.b" and "a.test.b" but not "test2.a.b"
 *   e.g. "test.a" matches "test.a" and "b.test.a" but not "test.aa"
 *
 * With one or more wildcards, the filter is applied to the full path
 * string. `*` matches any characters (including dots).
 *   e.g. "test*" matches "test.a", "test1.a", "test23.a.b"
 *   e.g. "test*a" matches "test123.bbb.ccca"
 *   e.g. "test.*.a" matches "test.bbb.a"
 */
export const matchesFilter = (fullPath: string, filter: string): boolean => {
  if (filter.includes("*")) {
    const escaped = filter.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`).test(fullPath);
  }

  const pathParts = fullPath.split(".");
  const filterParts = filter.split(".");
  if (filterParts.length > pathParts.length) return false;

  const maxStart = pathParts.length - filterParts.length;
  for (let i = 0; i <= maxStart; i++) {
    let ok = true;
    for (let j = 0; j < filterParts.length; j++) {
      if (filterParts[j] !== pathParts[i + j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
};

/**
 * Filter a list of properties by a filter string (path + optional =value).
 */
export const filterProps = <T extends { objectName: string; name: string; value: unknown }>(
  props: T[],
  filter: string,
): T[] => {
  const { path, value } = parseFilter(filter);
  return props.filter((p) => {
    const full = `${p.objectName}.${p.name}`;
    if (!matchesFilter(full, path)) return false;
    if (value !== undefined && !matchesValue(p.value, value)) return false;
    return true;
  });
};
