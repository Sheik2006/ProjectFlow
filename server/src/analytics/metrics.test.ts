import { describe, expect, it } from "vitest";
import {
  countWorkingDays,
  progressPercent,
  utilizationPercent,
} from "./metrics.js";

describe("analytics metric calculations", () => {
  it("calculates progress and handles projects with no tasks", () => {
    expect(progressPercent(3, 8)).toBe(38);
    expect(progressPercent(0, 0)).toBe(0);
  });

  it("calculates capacity usage and handles zero available capacity", () => {
    expect(utilizationPercent(30, 40)).toBe(75);
    expect(utilizationPercent(4, 0)).toBe(100);
    expect(utilizationPercent(0, 0)).toBe(0);
  });

  it("counts weekdays in the inclusive analytics date range", () => {
    expect(countWorkingDays(
      new Date("2026-01-09T00:00:00.000Z"),
      new Date("2026-01-12T00:00:00.000Z"),
    )).toBe(2);
  });
});
