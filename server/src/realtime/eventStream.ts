interface UserEventStream {
  status(code: number): UserEventStream;
  setHeader(name: string, value: string): UserEventStream;
  flushHeaders(): void;
  write(chunk: string): boolean;
  destroyed: boolean;
  writableEnded: boolean;
}

const streamsByUser = new Map<string, Set<UserEventStream>>();

export function attachUserStream(userId: string, response: UserEventStream): () => void {
  let streams = streamsByUser.get(userId);
  if (!streams) {
    streams = new Set<UserEventStream>();
    streamsByUser.set(userId, streams);
  }
  streams.add(response);
  response.status(200);
  response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders();
  response.write(": connected\n\n");

  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) response.write(": heartbeat\n\n");
  }, 25_000);

  return () => {
    clearInterval(heartbeat);
    streams?.delete(response);
    if (streams?.size === 0) streamsByUser.delete(userId);
  };
}

export function publishToUsers(
  userIds: string[],
  event: { id: string; type: string; data: Record<string, unknown> },
): void {
  const serialized = JSON.stringify(event.data);
  for (const userId of new Set(userIds)) {
    for (const response of streamsByUser.get(userId) ?? []) {
      if (!response.destroyed && !response.writableEnded) {
        response.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${serialized}\n\n`);
      }
    }
  }
}
