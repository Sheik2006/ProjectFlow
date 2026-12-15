import { describe, expect, it } from "vitest";
import { createTaskInputSchema, userRoleSchema } from "./index.js";

describe("shared API contracts", () => {
  it("defaults task workflow values and rejects an empty title", () => {
    const task = createTaskInputSchema.parse({ title: "  Ship the release  " });

    expect(task.title).toBe("Ship the release");
    expect(task.status).toBe("backlog");
    expect(task.priority).toBe("medium");
    expect(() => createTaskInputSchema.parse({ title: " " })).toThrow();
  });

  it("accepts only defined workspace roles", () => {
    expect(userRoleSchema.parse("project_manager")).toBe("project_manager");
    expect(() => userRoleSchema.parse("superuser")).toThrow();
  });
});
