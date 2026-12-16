import { AsyncLocalStorage } from "node:async_hooks";

/** Per-request context that code deep in a call stack (such as audit writes) can read. */
export type RequestStore = {
  requestId: string;
  userAgent: string | null;
};

export const requestStore = new AsyncLocalStorage<RequestStore>();

export function currentRequest(): RequestStore | undefined {
  return requestStore.getStore();
}
