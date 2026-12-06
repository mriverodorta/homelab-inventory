import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import dnsPromises from 'node:dns/promises'

const audit = join(dirname(process.env.DATA_DIR), 'network-denials.jsonl')
function deny(kind) {
  appendFileSync(audit, JSON.stringify({ kind }) + '\n', { mode: 0o600 })
  throw new Error(`Isolated migration runtime blocked ${kind}.`)
}
function allowed(host) { return host === '127.0.0.1' || host === '::1' || host === '[::1]' }
const fetchOriginal = globalThis.fetch
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (!allowed(url.hostname)) return deny('fetch')
  return fetchOriginal(input, options)
}
const connectOriginal = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof options === 'object' ? options.host : typeof args[1] === 'string' ? args[1] : '127.0.0.1'
  if (!allowed(host ?? '127.0.0.1')) return deny('socket')
  return connectOriginal.apply(this, args)
}
// Bun's HTTP Server does not inherit net.Server.listen. Guard each server implementation.
for (const prototype of new Set([net.Server.prototype, http.Server.prototype, https.Server.prototype])) {
  const listenOriginal = prototype.listen
  prototype.listen = function (...args) {
    if (typeof args[0] === 'number' || /^\d+$/.test(String(args[0]))) {
      const callback = args.find(value => typeof value === 'function')
      return listenOriginal.call(this, Number(args[0]), '127.0.0.1', callback)
    }
    if (args[0] && typeof args[0] === 'object' && args[0].port !== undefined) {
      return listenOriginal.call(this, { ...args[0], host: '127.0.0.1' }, ...args.slice(1))
    }
    return deny('listen')
  }
}
for (const api of [dns, dnsPromises]) {
  for (const name of Object.keys(api)) {
    if (name === 'lookup' || name === 'lookupService' || name.startsWith('resolve')) {
      const original = api[name]
      if (typeof original !== 'function') continue
      api[name] = function (host, ...args) {
        if (!allowed(host)) return deny('dns')
        return original.call(this, host, ...args)
      }
    }
  }
}
