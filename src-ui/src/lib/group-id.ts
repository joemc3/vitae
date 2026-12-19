// A value no other entry has. At most 64 characters, as the server allows.
export function newGroupId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
