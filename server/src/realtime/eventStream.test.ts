import { describe, expect, it } from "vitest";
import { attachUserStream, publishToUsers } from "./eventStream.js";

class FakeStream {
  destroyed = false;
  writableEnded = false;
  chunks: string[] = [];

  status(_code: number) {
    return this;
  }

  setHeader(_name: string, _value: string) {
    return this;
  }

  flushHeaders() {}

  write(chunk: string) {
    this.chunks.push(chunk);
    return true;
  }
}

describe("authenticated user event streams", () => {
  it("publishes only to requested recipients and allows streams to detach", () => {
    const firstRecipient = new FakeStream();
    const otherRecipient = new FakeStream();
    const detachFirst = attachUserStream("recipient-1", firstRecipient);
    const detachOther = attachUserStream("recipient-2", otherRecipient);

    publishToUsers(["recipient-1", "recipient-1"], {
      id: "event-1",
      type: "review.updated",
      data: { title: "Review complete" },
    });

    expect(firstRecipient.chunks.join("")).toContain("event: review.updated");
    expect(firstRecipient.chunks.join("")).toContain('"title":"Review complete"');
    expect(otherRecipient.chunks.join("")).not.toContain("event: review.updated");

    detachFirst();
    publishToUsers(["recipient-1"], {
      id: "event-2",
      type: "review.updated",
      data: { title: "Detached" },
    });
    expect(firstRecipient.chunks.join("")).not.toContain('"title":"Detached"');
    detachOther();
  });
});
