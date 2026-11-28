// Copyright (c) 2026 VeilAssist. All rights reserved.
// Where on-device models live on disk and how to tell what is there. transformers.js caches each model under
// <modelDir>/<org>/<name>/ (config.json, tokenizer files, onnx/<weights>), so the same layout is used here to
// detect a finished download, measure the size, and delete a model. Everything that turns a model id into a
// path goes through modelPath(), which refuses anything that could leave modelDir.
//
// A finished download is recognised by a completion marker, not by the weights file existing: transformers.js
// writes the weights in place while streaming, so a file can be present and truncated (app quit, connection
// lost). After a model has downloaded AND loaded, the marker <model folder>/.veilassist-complete records the
// weights size; "downloaded" means marker + matching size + config.json. A folder without a valid marker is
// never reported as installed and is cleaned up (self-healed) by the service when loading it fails.

const fs = require('node:fs')
const path = require('node:path')

// transformers.js names the weights file after the dtype it was asked for.
const DTYPE_SUFFIX = Object.freeze({
  fp32: '',
  fp16: '_fp16',
  q8: '_quantized',
  int8: '_int8',
  uint8: '_uint8',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
})

/** The weights file the worker loads for a dtype, relative to the model folder. */
function weightsFile(dtype) {
  const suffix = Object.prototype.hasOwnProperty.call(DTYPE_SUFFIX, dtype) ? DTYPE_SUFFIX[dtype] : `_${dtype}`
  return `onnx/model${suffix}.onnx`
}

/**
 * Absolute folder of a model id inside modelDir, or null when the id is not a plain "org/name" (or "name") made
 * of safe characters, or when the resolved path would not be strictly inside modelDir.
 */
function modelPath(modelDir, modelId) {
  if (typeof modelDir !== 'string' || !modelDir.trim() || typeof modelId !== 'string') return null
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(modelId)) return null
  if (modelId.split('/').some((part) => part === '.' || part === '..')) return null
  const root = path.resolve(modelDir)
  const target = path.resolve(root, ...modelId.split('/'))
  if (target === root || !target.startsWith(root + path.sep)) return null
  return target
}

const MARKER_NAME = '.veilassist-complete'

function fileSize(file) {
  try {
    const stat = fs.statSync(file)
    return stat.isFile() ? stat.size : -1
  } catch {
    return -1
  }
}

/** The weights file (and the external data file some models have) and config.json exist, whatever their size. */
function hasWeights(modelDir, spec) {
  const dir = spec && modelPath(modelDir, spec.id)
  if (!dir) return false
  const weights = path.join(dir, ...weightsFile(spec.dtype).split('/'))
  if (fileSize(weights) < 0) return false
  if (spec.externalData && fileSize(`${weights}_data`) < 0) return false
  return fileSize(path.join(dir, 'config.json')) >= 0
}

/** The parsed completion marker of a model, or null when it is missing or unreadable. */
function readMarker(modelDir, modelId) {
  const dir = modelPath(modelDir, modelId)
  if (!dir) return null
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(dir, MARKER_NAME), 'utf8'))
    return marker && typeof marker === 'object' ? marker : null
  } catch {
    return null
  }
}

/**
 * True only for a COMPLETE model: the marker exists and names this model and dtype, the weights file (and the
 * data file, when the model has one) has exactly the recorded size, and config.json exists.
 */
function isDownloaded(modelDir, spec) {
  const dir = spec && modelPath(modelDir, spec.id)
  if (!dir) return false
  const marker = readMarker(modelDir, spec.id)
  if (!marker || marker.id !== spec.id || marker.dtype !== spec.dtype) return false
  if (!Number.isInteger(marker.bytes) || marker.bytes <= 0) return false
  const weights = path.join(dir, ...weightsFile(spec.dtype).split('/'))
  if (fileSize(weights) !== marker.bytes) return false
  if (spec.externalData && fileSize(`${weights}_data`) !== marker.dataBytes) return false
  return fileSize(path.join(dir, 'config.json')) >= 0
}

/**
 * Record that a model downloaded and loaded successfully. Writes nothing (and returns false) when the files are not
 * all there, so an incomplete folder can never be marked complete.
 */
function writeMarker(modelDir, spec) {
  const dir = spec && modelPath(modelDir, spec.id)
  if (!dir || !hasWeights(modelDir, spec)) return false
  const weights = path.join(dir, ...weightsFile(spec.dtype).split('/'))
  const marker = { id: spec.id, dtype: spec.dtype, bytes: fileSize(weights), at: new Date().toISOString() }
  if (spec.externalData) marker.dataBytes = fileSize(`${weights}_data`)
  try {
    const target = path.join(dir, MARKER_NAME)
    const temp = `${target}.tmp`
    fs.writeFileSync(temp, JSON.stringify(marker))
    fs.renameSync(temp, target)
    return true
  } catch {
    return false
  }
}

/** Bytes used by a model folder (0 when it does not exist). Use diskMbIfComplete for what the UI shows. */
function diskBytes(modelDir, modelId) {
  const dir = modelPath(modelDir, modelId)
  if (!dir) return 0
  let total = 0
  const walk = (folder) => {
    let entries
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else {
        try {
          total += fs.statSync(full).size
        } catch {
          // file vanished while measuring
        }
      }
    }
  }
  walk(dir)
  return total
}

function diskMb(modelDir, modelId) {
  return Math.round((diskBytes(modelDir, modelId) / 1e6) * 10) / 10
}

/** Real size on disk for a complete model; 0 for a missing or partial one. */
function diskMbIfComplete(modelDir, spec) {
  return isDownloaded(modelDir, spec) ? diskMb(modelDir, spec.id) : 0
}

/** Delete a model folder. Returns false (and deletes nothing) when the id does not resolve inside modelDir. */
function removeModelFolder(modelDir, modelId) {
  const dir = modelPath(modelDir, modelId)
  if (!dir) return false
  // Windows can hold a file for a moment after a failed load, so retry the delete briefly.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
  // drop the organisation folder too when this was its last model
  const parent = path.dirname(dir)
  if (path.resolve(parent) !== path.resolve(modelDir)) {
    try {
      fs.rmdirSync(parent)
    } catch {
      // not empty: other models of the same organisation are still there
    }
  }
  return true
}

module.exports = {
  DTYPE_SUFFIX,
  MARKER_NAME,
  weightsFile,
  modelPath,
  hasWeights,
  readMarker,
  isDownloaded,
  writeMarker,
  diskBytes,
  diskMb,
  diskMbIfComplete,
  removeModelFolder,
}
