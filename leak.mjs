import { queryObjects } from "node:v8"
import { dep, wrap } from "optimism"

const depend = dep()
const read = wrap(
  (id) => {
    depend(id) // the result of read(id) depends on the key id
    return id.length
  },
  { max: 100, makeCacheKey: (id) => id }, // keep the newest 100 results
)

const before = queryObjects(Set, { format: "count" })

for (let n = 1; n <= 200_000; n++) read(`item:${n}`)

globalThis.gc()
console.log("cached results:", read.size)
console.log("Set objects left in memory:", queryObjects(Set, { format: "count" }) - before)
