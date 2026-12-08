import { measure, nextTick } from "./measure.mjs"

const COMMENTS = 100_000
const SHOWN = 50

export async function runChat({ ApolloClient, ApolloLink, InMemoryCache, Observable, gql, label }) {
  const FEED = gql`
    query Feed {
      feed {
        id
        body
      }
    }
  `
  const COMMENT_ADDED = gql`
    subscription CommentAdded {
      commentAdded {
        id
        body
      }
    }
  `

  let publish
  const link = new ApolloLink((operation) =>
    operation.operationName === "Feed"
      ? new Observable((observer) => {
          observer.next({ data: { feed: [] } })
          observer.complete()
        })
      : new Observable((observer) => {
          publish = (comment) => observer.next({ data: { commentAdded: comment } })
        }),
  )
  const client = new ApolloClient({ link, cache: new InMemoryCache() })

  const feed = client.watchQuery({ query: FEED })
  feed.subscribe(() => {})
  await nextTick()
  feed.subscribeToMore({
    document: COMMENT_ADDED,
    updateQuery: (previous, { subscriptionData }) => ({
      feed: [...previous.feed, subscriptionData.data.commentAdded].slice(-SHOWN),
    }),
  })
  await nextTick()

  const start = measure()
  const rows = []
  for (let n = 1; n <= COMMENTS; n++) {
    publish({ __typename: "Comment", id: String(n), body: `comment ${n}` })
    await nextTick()
    client.cache.gc()
    if (n % (COMMENTS / 5) === 0) {
      const now = measure()
      rows.push({
        "comments received": n,
        "comments in the cache": Object.keys(client.cache.extract()).filter((id) => id.startsWith("Comment:")).length,
        "Set objects still in memory": now.sets - start.sets,
        "heap growth (MB)": +(now.heap - start.heap).toFixed(1),
      })
    }
  }

  console.log(`\n${label}`)
  console.table(rows)
  client.stop()
}
