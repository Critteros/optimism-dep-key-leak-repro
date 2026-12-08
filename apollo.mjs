import { ApolloClient, ApolloLink, gql, InMemoryCache } from "@apollo/client"
import { createRequire } from "node:module"
import { Observable } from "rxjs"
import { runChat } from "./chat.mjs"

const require = createRequire(import.meta.url)
const apollo = require("@apollo/client/package.json").version
const optimism = require("optimism/package.json").version
await runChat({ ApolloClient, ApolloLink, InMemoryCache, Observable, gql, label: `@apollo/client ${apollo}, optimism ${optimism}` })
