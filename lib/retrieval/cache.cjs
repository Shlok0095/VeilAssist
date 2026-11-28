// Copyright (c) 2026 VeilAssist. All rights reserved.
// In-memory LRU for embedding vectors, keyed provider + model + dimensions + input type + sha1(text).

const crypto = require('node:crypto')

function sha1(text) {
  return crypto.createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex')
}

function embeddingCacheKey(provider, model, dimensions, inputType, textHash) {
  return `${provider}|${model}|${dimensions == null ? '-' : dimensions}|${inputType}|${textHash}`
}

function createLruCache(max = 6000) {
  const map = new Map()
  const limit = Math.max(1, Math.floor(max) || 1)
  return {
    get(key) {
      if (!map.has(key)) return undefined
      const value = map.get(key)
      map.delete(key)
      map.set(key, value)
      return value
    },
    has(key) {
      return map.has(key)
    },
    set(key, value) {
      if (map.has(key)) map.delete(key)
      map.set(key, value)
      while (map.size > limit) map.delete(map.keys().next().value)
    },
    delete(key) {
      return map.delete(key)
    },
    keys() {
      return [...map.keys()]
    },
    clear() {
      map.clear()
    },
    get size() {
      return map.size
    },
  }
}

module.exports = { sha1, embeddingCacheKey, createLruCache }
