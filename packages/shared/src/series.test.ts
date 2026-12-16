import { describe, expect, it } from "vitest";
import { buildDailyCounts } from "./series";

describe("buildDailyCounts", () => {
  const now = new Date("2026-03-08T23:59:00.000Z");

  it("returns an all-zero series when there are no events", () => {
    const series = buildDailyCounts(now, 3, []);
    expect(series).toEqual([
      { date: "2026-03-06", count: 0 },
      { date: "2026-03-07", count: 0 },
      { date: "2026-03-08", count: 0 },
    ]);
  });

  it("counts events on their UTC day and ignores events outside the window", () => {
    const series = buildDailyCounts(now, 2, [
      new Date("2026-03-08T00:05:00.000Z"),
      new Date("2026-03-08T23:30:00.000Z"),
      new Date("2026-03-07T23:00:00.000Z"),
      new Date("2026-03-01T12:00:00.000Z"),
    ]);
    expect(series).toEqual([
      { date: "2026-03-07", count: 1 },
      { date: "2026-03-08", count: 2 },
    ]);
  });
});
