import { measure } from "./measure.mjs"

const ITEMS = 200_000
const LIVE = 100

const REMOVALS = { lru: "LRU eviction (max)", forget: "read.forget()" }

// One case for each process: memory that an earlier run leaves in the heap changes the start value of the next run
export function runFeed({ dep, wrap, label, removal }) {
  const items = ITEMS.toLocaleString("en")
  console.log(`\n${label}: ${items} items, ${LIVE} live at a time, old entries removed by ${REMOVALS[removal]}`)
  feed({ dep, wrap, removal: REMOVALS[removal] })
}

function feed({ dep, wrap, removal }) {
  const lru = removal.startsWith("LRU")
  const depend = dep()
  const store = new Map()
  const read = wrap(
    (id) => {
      depend(id)
      return store.get(id)
    },
    // The default cache key prefix tree keeps each string argument, which would add to the measurement
    { makeCacheKey: (id) => id, ...(lru ? { max: LIVE } : {}) },
  )

  const start = measure()
  const rows = []
  const row = (itemsRead) => {
    const now = measure()
    rows.push({
      "items read": itemsRead,
      "cached results": read.size,
      "Set objects still in memory": now.sets - start.sets,
      "heap growth (MB)": +(now.heap - start.heap).toFixed(1),
    })
  }

  for (let n = 1; n <= ITEMS; n++) {
    store.set(`item:${n}`, { n })
    read(`item:${n}`)
    if (n > LIVE) {
      const old = `item:${n - LIVE}`
      store.delete(old)
      if (!lru) read.forget(old)
    }
    if (n % (ITEMS / 4) === 0) row(n.toLocaleString("en"))
  }

  // depend.dirty(key) is the only call that deletes a key from the dep map
  for (let n = 1; n <= ITEMS; n++) depend.dirty(`item:${n}`)
  row(`${ITEMS.toLocaleString("en")}, then depend.dirty() on each key`)

  console.table(rows)
}
