/**
 * The two stores the skylight-mcp library asks an importer for, backed by one
 * Durable Object's storage. Only code running inside that object can build them,
 * so the object is the single writer.
 *
 * Both use the synchronous key-value API: a read followed by a delete cannot be
 * interleaved with another call, which is what makes take() atomic.
 */
import type { CredentialStore } from "@davidwoods/skylight-mcp";

export type StoredCredential = NonNullable<Awaited<ReturnType<CredentialStore["read"]>>>;

const CREDENTIAL_KEY = "credential";
const PENDING_KEY = "pending";

export function credentialStore(storage: DurableObjectStorage): CredentialStore {
  return {
    name: "mantel-durable-object",
    async read() {
      return storage.kv.get<StoredCredential>(CREDENTIAL_KEY) ?? null;
    },
    async write(credential) {
      storage.kv.put(CREDENTIAL_KEY, credential);
    },
    async delete() {
      return storage.kv.delete(CREDENTIAL_KEY);
    },
  };
}

/** Holds one in-progress sign-in. take() returns it once and removes it in the same step. */
export interface PendingStore<T> {
  save(value: T): Promise<void>;
  take(): Promise<T | null>;
}

export function pendingStore<T>(storage: DurableObjectStorage): PendingStore<T> {
  return {
    async save(value) {
      storage.kv.put(PENDING_KEY, value);
    },
    async take() {
      const value = storage.kv.get<T>(PENDING_KEY);
      storage.kv.delete(PENDING_KEY);
      return value ?? null;
    },
  };
}
