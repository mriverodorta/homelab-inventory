import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const root = resolve(process.argv[2])
if (!root.startsWith('/private/tmp/hli-rf13-viewer-')) throw new Error('A disposable viewer consumer is required.')
const { preview } = await import(pathToFileURL(resolve(root, 'node_modules/vite/dist/node/index.js')).href)
await preview({ configFile: false, root, preview: { host: '127.0.0.1', port: 8893, strictPort: true } })
