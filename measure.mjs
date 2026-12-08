import { queryObjects } from "node:v8"

export function measure() {
  globalThis.gc()
  return {
    sets: queryObjects(Set, { format: "count" }),
    heap: process.memoryUsage().heapUsed / 2 ** 20,
  }
}

export const nextTick = () => new Promise((resolve) => setImmediate(resolve))
