import { dep, wrap } from "optimism"
import { createRequire } from "node:module"
import { runFeed } from "./feed.mjs"

const { version } = createRequire(import.meta.url)("optimism/package.json")
runFeed({ dep, wrap, label: `optimism ${version}`, removal: process.argv[2] })
