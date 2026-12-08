# dep() keeps each key after the last entry that depends on it is gone

[`optimism`](https://github.com/benjamn/optimism) caches the results of a function (`wrap`), and it makes a result out of date when a value that the function read changes (`dep`). Apollo Client builds the result cache of `InMemoryCache` on these two calls

This cache has a limit of 100 results, but its memory grows with each new argument:

```js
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
```

```
cached results: 100
Set objects left in memory: 200201
```

Even though the cache is bounded, the number of `Set` objects still grows until `depend.dirty(key)` is called, which is not expected

So a live chat app uses more memory the longer it runs, while it keeps the same number of messages. The leak comes through Apollo Client, see [Impact on Apollo Client](#impact-on-apollo-client)

Reproduced on `optimism` 0.18.1, the latest release. 0.18.0 has the same `dep.js` and `entry.js`

## Run

```sh
npm install
npm run example            # the code above
npm test                   # the same case with heap numbers, for LRU eviction and for forget()
npm run test:apollo        # the same growth through @apollo/client 4.3.9
```

Tested on Node 24 with npm 11. The scripts count live `Set` objects with `v8.queryObjects()`, which needs Node 22 or later

| File | Contents |
| --- | --- |
| `leak.mjs` | The example above |
| `feed.mjs` | The example as a feed of 200,000 items, with a table |
| `chat.mjs` | The Apollo Client scenario |
| `measure.mjs` | Live `Set` objects and heap after a forced GC |
| `optimism.mjs`, `apollo.mjs` | Run the scenarios on the installed packages |

## What happens

1. `read("item:1")` runs the function. The function calls `depend("item:1")`, so `dep()` records that this result depends on the key `"item:1"`
2. `read` keeps at most 100 results (`max: 100`). When the loop reads `"item:101"`, the cache is over that limit, so it removes its oldest result, the one of `read("item:1")`
3. `dep()` removes the result from its record. The key `"item:1"` stays, with an empty `Set`
4. Only `depend.dirty("item:1")` deletes the key. An app usually does not make that call for a result that left the cache. It assumes that the eviction cleaned up everything

**Expected**: when the last result that depends on a key is gone, `dep()` drops the key too

A call to `read.forget(id)` has a similar outcome: the `Set`s still stay in `dep()`

## Measured

`npm test` reads 200,000 items and keeps the newest 100, one run with LRU eviction (`max: 100`) and one run with `read.forget(id)`

`optimism` 0.18.1:

| items read | cached results | Set objects still in memory | heap growth (MB) |
| --- | ---: | ---: | ---: |
| **LRU eviction (`max`)** | | | |
| 50,000 | 100 | 50,201 | 11.1 |
| 100,000 | 100 | 100,201 | 22.0 |
| 150,000 | 100 | 150,201 | 34.7 |
| 200,000 | 100 | 200,201 | 43.9 |
| 200,000, then `depend.dirty()` on each key | 100 | 301 | 0.3 |
| **`read.forget()`** | | | |
| 50,000 | 100 | 50,201 | 11.1 |
| 100,000 | 100 | 100,201 | 22.0 |
| 150,000 | 100 | 150,201 | 34.7 |
| 200,000 | 100 | 200,201 | 43.9 |
| 200,000, then `depend.dirty()` on each key | 100 | 301 | 0.3 |

### What the columns mean

`dep()` keeps one `Set` for each key, in a private `Map` (`depsByKey`). The script cannot read that `Map`, so it counts the live `Set` objects of the process

- **items read**: items that the feed got up to that row
- **cached results**: `read.size`, the entries in the LRU cache of `wrap`. It stays at 100, so eviction and `forget()` work
- **Set objects still in memory**: live `Set` objects after a forced GC, minus the count before the first item. The 100 cached entries hold about 300 of them
- **heap growth (MB)**: `heapUsed` after a forced GC, minus the value before the first item

`read` holds 100 results, but the `Set` count grows by one for each item read, and the heap by about 230 bytes for each item. When the script calls `depend.dirty()` on each key, the `Set` count and the heap go back to the start. So `dep()` holds this memory, not the cached results

## Cause

Paths and lines are for `optimism` at [`d5a62ac`](https://github.com/benjamn/optimism/tree/d5a62ac1b7764690c2b4b665bdee45f416ed330c) (`main`, version 0.18.1)

`dep()` keeps a `Map` from each key to the `Set` of entries that depend on it. When an entry goes, optimism removes the entry from the `Set`, but it does not remove the key from the `Map`. So after the last entry of a key goes, the key and its empty `Set` stay in memory until `depend.dirty(key)` runs

### What the `Map` stores

- An `Entry` is one cached result of a wrapped function. `wrap` keeps its entries in an LRU cache
- `depend = dep()` makes a dependency tracker with a private `Map`, `depsByKey`. While a wrapped function runs, it calls `depend(key)`, and that links its entry to the key
- `depsByKey` maps each key to a `Set` (the code names it `dep`). The `Set` holds the entries that called `depend(key)`, and `depend.dirty(key)` uses it to make them out of date
- Each entry also holds the `Set`s that it is in (`entry.deps`), so that it can remove itself from them

`depsByKey` after `read("item:1")` and `read("item:2")`, when the LRU cache has evicted the entry of `item:1`:

```
depsByKey: Map
├─ "item:1" ──► Set {}             its entry is gone, the key and the empty Set stay
└─ "item:2" ──► Set { entry }      the cached result of read("item:2")
```

An entry holds only the `Set`s. It does not hold `depsByKey` or the key, so it can empty a `Set`, but it cannot delete the key

### The code, from `depend(key)` to the `Set` that stays

[`src/dep.ts:33-46`](https://github.com/benjamn/optimism/blob/d5a62ac1b7764690c2b4b665bdee45f416ed330c/src/dep.ts#L33-L46)

```ts
function depend(key: TKey) {
  const parent = parentEntrySlot.getValue(); // the entry of the wrapped function that runs now
  if (parent) {
    let dep = depsByKey.get(key);
    if (!dep) {
      depsByKey.set(key, dep = new Set as Dep<TKey>); // the first read of a key adds it to the Map
    }
    parent.dependOn(dep);
    // ...
  }
}
```

[`src/entry.ts:140-146`](https://github.com/benjamn/optimism/blob/d5a62ac1b7764690c2b4b665bdee45f416ed330c/src/entry.ts#L140-L146)

```ts
public dependOn(dep: Dep<any>) {
  dep.add(this); // the Set of the key gets the entry
  if (! this.deps) {
    this.deps = emptySetPool.pop() || new Set<Set<AnyEntry>>();
  }
  this.deps.add(dep); // the entry keeps the Set, not the key
}
```

[`src/index.ts:149-152`](https://github.com/benjamn/optimism/blob/d5a62ac1b7764690c2b4b665bdee45f416ed330c/src/index.ts#L149-L152)

```ts
// wrap(): the LRU cache disposes each entry that it evicts.
// read.forget() calls cache.delete(key), which disposes the entry in the same way
const cache: CommonCache<TCacheKey, Entry<TArgs, TResult>> =
  typeof cacheOption === "function"
    ? new cacheOption(max, entry => entry.dispose())
    : cacheOption;
```

[`src/entry.ts:106-112`](https://github.com/benjamn/optimism/blob/d5a62ac1b7764690c2b4b665bdee45f416ed330c/src/entry.ts#L106-L112)

```ts
public dispose() {
  this.setDirty();
  forgetChildren(this); // calls this.forgetDeps()
  // ...
}
```

[`src/entry.ts:148-155`](https://github.com/benjamn/optimism/blob/d5a62ac1b7764690c2b4b665bdee45f416ed330c/src/entry.ts#L148-L155)

```ts
public forgetDeps() {
  if (this.deps) {
    arrayFromSet(this.deps).forEach(dep => dep.delete(this)); // the entry leaves the Set of each key
    this.deps.clear();
    emptySetPool.push(this.deps);
    this.deps = null;
    // depsByKey still maps each key to its Set, which can now be empty
  }
}
```

## Impact on Apollo Client

`InMemoryCache` uses `dep()` for its result caching, and it has a group of keys that it never dirties. A chat that removes old comments shows the growth (`npm run test:apollo`):

1. `useQuery(FEED)` shows the comments. The script calls `client.watchQuery`, as `useQuery` usually does
2. `subscribeToMore` adds each new comment, and its `updateQuery` keeps the newest 50
3. After each new comment, the app calls `cache.gc()` to remove the comment that dropped out

`@apollo/client` 4.3.9 with `optimism` 0.18.1 and a default `InMemoryCache`:

| comments received | comments in the cache | Set objects still in memory | heap growth (MB) |
| ---: | ---: | ---: | ---: |
| 20,000 | 50 | 80,765 | 55.2 |
| 40,000 | 50 | 160,765 | 109.9 |
| 60,000 | 50 | 240,765 | 158.0 |
| 80,000 | 50 | 320,765 | 218.9 |
| 100,000 | 50 | 400,765 | 267.2 |

The cache holds 50 comments, but the `Set` count grows by 4 for each comment received. Each comment adds 4 keys: one for `__exists` and one for each field (`__typename`, `id`, `body`)

`InMemoryCache` also keeps the id of each removed entity in its own prefix trees. That is a separate issue in Apollo Client, and it adds to the heap growth in this table

## Related

- [#497](https://github.com/benjamn/optimism/issues/497): the report of this growth (2023-02-28)
- [#498](https://github.com/benjamn/optimism/pull/498): deletes the key in `forgetDeps()`, released in 0.17.0
- [#518](https://github.com/benjamn/optimism/pull/518): reverted #498 in 0.17.1, because some Apollo watch queries stopped updating
- [#520](https://github.com/benjamn/optimism/pull/520): a corrected version of #498, with tests. It stayed a draft with no review, and its author closed it on 2024-11-12
