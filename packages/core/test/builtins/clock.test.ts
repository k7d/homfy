import { describe, it, expect } from "vitest";
import { formatDateTimeInTz } from "../../src/builtins/clock.js";

describe("formatDateTimeInTz", () => {
  it("formats a date in UTC", () => {
    const date = new Date("2026-03-08T15:02:42Z");
    const result = formatDateTimeInTz(date, "UTC");
    expect(result).toBe("2026-03-08 15:02:42");
  });

  it("formats a date in a positive-offset timezone", () => {
    const date = new Date("2026-03-08T15:02:42Z");
    const result = formatDateTimeInTz(date, "Europe/Berlin");
    // March 8, 2026 is before last Sunday of March → CET (UTC+1)
    expect(result).toBe("2026-03-08 16:02:42");
  });

  it("formats a date in a negative-offset timezone", () => {
    const date = new Date("2026-03-08T15:02:42Z");
    const result = formatDateTimeInTz(date, "America/New_York");
    // March 8 2026 → DST started → EDT (UTC-4)
    expect(result).toBe("2026-03-08 11:02:42");
  });

  it("formats in Asia/Tokyo", () => {
    const date = new Date("2026-06-15T12:00:00Z");
    const result = formatDateTimeInTz(date, "Asia/Tokyo");
    // JST is always UTC+9
    expect(result).toBe("2026-06-15 21:00:00");
  });

  it("handles midnight correctly", () => {
    const date = new Date("2026-03-08T23:30:00Z");
    const result = formatDateTimeInTz(date, "Europe/Berlin");
    // CET = UTC+1 → 00:30 next day
    expect(result).toBe("2026-03-09 00:30:00");
  });
});
