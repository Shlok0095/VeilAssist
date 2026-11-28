// Copyright (c) 2026 VeilAssist. All rights reserved.
// "Your own rerank server": the card shown on the Retrieval tab when the reranker provider is "Custom server". The
// user runs the server (Text Embeddings Inference, Infinity, LM Studio, ...); the question and a few passages of the
// resume and documents go to the address entered here, so the card says where that is (this computer, the local
// network, the internet) while the address is typed. Fields save by themselves (about 600 ms after typing stops, or on
// leaving the field), an address the service would refuse is never saved, and the optional key is never shown back.

import React, { useId, useState } from 'react'
import { CircleAlert, ExternalLink, TriangleAlert } from './icons'
import { CheckmarkSelect, SecretKeyField } from './SettingsComponents'
import { useDraftSetting } from './useDraftSetting'
import {
  FORMAT_OPTIONS,
  TEI_DOCS_URL,
  classifyServerAddress,
  describeLastServerTest,
  describeSelectedProblem,
  describeWhere,
  formatLabel,
  normalizeFormat,
} from './customRerankerUi.js'

// Used only when the catalog does not carry the provider's own wording (an older backend).
const FALLBACK_LABELS = {
  customRerankerUrl: 'Server address',
  customRerankerKey: 'API key (optional)',
  customRerankerModel: 'Model name (optional)',
  customRerankerFormat: 'Request format',
}
const FALLBACK_HELP = [
  'Use this to rank with a reranker server you run yourself. The question and up to 12 passages are sent to the address you enter.',
  'Text Embeddings Inference: run it with a reranker model such as BAAI/bge-reranker-base and use http://localhost:8080',
  'Plain http works only for this computer and your local network; any other server needs https. Leave the format on auto unless the test fails.',
]
const SAVE_NOTE = 'Saves automatically. Test uses the saved address.'

function fieldOf(provider, key) {
  return (Array.isArray(provider?.fields) ? provider.fields : []).find((f) => f && f.key === key) || null
}

/**
 * @param {object} props
 * @param {object | null} [props.provider] the "custom" entry of the reranker catalog (field labels, help lines)
 * @param {string} props.url the saved server address
 * @param {string} props.model the saved model name
 * @param {string} props.format the saved request format
 * @param {boolean} props.keySaved whether an API key is saved (the key itself is never available here)
 * @param {object} [props.custom] status.custom from retrieval:get-status (scope, problem, format, lastTest, ...)
 * @param {boolean} props.enabled whether Find the right passages is on
 * @param {null | { state: 'testing' } | { state: 'ok' | 'error', text: string }} [props.test] the last Test of this session
 * @param {(key: string, value: string) => Promise<boolean>} props.onChange saves one plain setting; false = not saved
 * @param {(text: string) => Promise<boolean>} props.onSaveKey saves the key; false = not saved
 * @param {() => Promise<boolean>} [props.onClearKey] forgets the saved key (offered only when a key is saved)
 * @param {() => void} props.onTest tests the SAVED server
 * @param {number} [props.now] clock for "2 minutes ago" (tests only)
 * @param {object} [props.preview] seeds the first render (keyDraft, touched) for tests and screenshots
 */
export default function CustomRerankerCard({ provider = null, url, model, format, keySaved, custom, enabled, test = null, onChange, onSaveKey, onClearKey, onTest, now, preview }) {
  const uid = useId()
  const ids = {
    title: `${uid}-title`,
    url: `${uid}-url`,
    where: `${uid}-where`,
    urlHelp: `${uid}-url-help`,
    model: `${uid}-model`,
    modelHelp: `${uid}-model-help`,
    format: `${uid}-format`,
    formatLabel: `${uid}-format-label`,
    formatHelp: `${uid}-format-help`,
    note: `${uid}-note`,
  }
  const label = (key) => fieldOf(provider, key)?.label || FALLBACK_LABELS[key]
  const helpLines = Array.isArray(provider?.help) && provider.help.length ? provider.help.filter((l) => typeof l === 'string' && l.trim()) : FALLBACK_HELP

  const [removingKey, setRemovingKey] = useState(false)
  const [keyDraft, setKeyDraft] = useState(preview?.keyDraft ?? '')
  const [touched, setTouched] = useState(preview?.touched ?? false)
  const [saveError, setSaveError] = useState(preview?.saveError ?? '')
  // Said aloud once a field has been saved or refused; typing itself is not announced.
  const [said, setSaid] = useState('')

  const savedUrl = String(url ?? '').trim()

  const commitUrl = async (next) => {
    const text = String(next ?? '').trim()
    if (text === savedUrl) return
    // An address the service would refuse is never saved: the sentence is shown instead.
    if (text) {
      const check = classifyServerAddress(text)
      if (!check.ok) {
        setTouched(true)
        setSaid(check.error)
        return
      }
    }
    setSaveError('')
    const ok = await onChange('customRerankerUrl', text)
    if (ok === false) {
      setSaveError('Could not save the address. Try again.')
      setSaid('Could not save the address. Try again.')
    } else {
      setSaid(text ? 'Server address saved.' : 'Server address cleared.')
    }
  }
  const urlDraft = useDraftSetting(String(url ?? ''), commitUrl, { delay: 600, normalize: (v) => String(v ?? '').trim() })

  const commitModel = async (next) => {
    const text = String(next ?? '').replace(/\s+/g, ' ').trim()
    if (text === String(model ?? '')) return
    const ok = await onChange('customRerankerModel', text)
    setSaid(ok === false ? 'Could not save the model name. Try again.' : 'Model name saved.')
  }
  const modelDraft = useDraftSetting(String(model ?? ''), commitModel, { delay: 600, normalize: (v) => String(v ?? '').replace(/\s+/g, ' ').trim() })

  const draftUrl = urlDraft.value ?? ''
  const where = describeWhere(draftUrl)
  const draftCheck = draftUrl.trim() ? classifyServerAddress(draftUrl) : null
  const invalid = !!draftCheck && !draftCheck.ok
  // The address in the field is not the one that is saved yet (still being typed, refused, or not written).
  const unsaved = draftUrl.trim() !== savedUrl
  const savedUsable = savedUrl ? classifyServerAddress(savedUrl).ok : false
  const testing = test?.state === 'testing'
  const canTest = savedUsable && !unsaved && !testing

  let testHint = ''
  if (!savedUsable && !unsaved) testHint = savedUrl ? 'Fix the address to test it.' : 'Enter the server address to test it.'
  else if (unsaved && invalid) testHint = 'Fix the address to test it.'
  else if (unsaved) testHint = 'Waiting for the address to save…'

  const problemNote = describeSelectedProblem(custom)
  const last = !test && custom ? describeLastServerTest(custom.lastTest, now ?? Date.now()) : null
  const learned = custom && /^(cohere|tei)$/.test(String(custom.format)) ? custom.format : ''
  const chosenFormat = normalizeFormat(format)
  const formatHint =
    chosenFormat === 'auto' && learned
      ? `Auto is using the ${formatLabel(learned).replace(/ \(.*/, '')} format with your server.`
      : 'Leave this on Auto unless the test fails.'

  const WhereIcon = where.kind === 'refused' ? CircleAlert : TriangleAlert

  return (
    <div className="rerank-card" role="group" aria-labelledby={ids.title}>
      <h4 id={ids.title} className="rerank-card-title">
        Your own rerank server
      </h4>

      <div className="rerank-help">
        {helpLines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          <a
            href={TEI_DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="settings-link-btn"
            aria-label="Open the Text Embeddings Inference documentation"
          >
            Text Embeddings Inference documentation
            <ExternalLink size={12} strokeWidth={2} className="ml-1" aria-hidden="true" />
          </a>
        </p>
      </div>

      {problemNote ? (
        <p className="settings-note settings-note-warning rerank-problem" role="note">
          {problemNote}
        </p>
      ) : null}

      <div className="rerank-field">
        <label htmlFor={ids.url} className="rerank-label">
          {label('customRerankerUrl')}
        </label>
        <input
          id={ids.url}
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="input-shadow w-full px-3 py-2.5 text-[13px]"
          placeholder={fieldOf(provider, 'customRerankerUrl')?.placeholder || 'http://localhost:8080'}
          {...urlDraft.inputProps}
          onBlur={(e) => {
            setTouched(true)
            urlDraft.inputProps.onBlur(e)
          }}
          aria-invalid={invalid && touched ? true : undefined}
          aria-describedby={`${ids.where} ${ids.urlHelp}`}
        />
        <div id={ids.where} className={`rerank-where rerank-where-${where.kind}${where.warn ? ' rerank-where-warn' : ''}`}>
          <span className="rerank-where-label">Where passages go</span>
          <span className="rerank-where-text">
            {where.warn ? <WhereIcon size={14} strokeWidth={2} className="rerank-where-icon" aria-hidden="true" /> : null}
            {where.text}
          </span>
          {where.host ? <span className="rerank-where-host">{where.host}</span> : null}
        </div>
        {where.kind !== 'empty' && !enabled && !invalid ? (
          <p className="rerank-field-note">Find the right passages is off, so nothing is sent yet.</p>
        ) : null}
        {invalid && savedUrl ? <p className="rerank-field-note">Not saved. The address saved before is still used.</p> : null}
        {saveError ? (
          <p className="rerank-error" role="alert">
            {saveError}
          </p>
        ) : null}
        <p id={ids.urlHelp} className="rerank-field-note">
          Start with http:// or https://, for example http://localhost:8080
        </p>
      </div>

      <div className="rerank-field">
        <SecretKeyField
          label={label('customRerankerKey')}
          saved={keySaved}
          placeholder="Paste API key (optional)"
          saveLabel={keySaved ? 'Replace' : 'Save'}
          value={keyDraft}
          onChange={setKeyDraft}
          onSave={async (text) => {
            const ok = await onSaveKey?.(text)
            if (ok !== false) setKeyDraft('')
            return ok
          }}
          hint={
            <>
              {keyDraft.trim() ? (
                <p className="settings-unsaved mt-2" role="status">
                  <span className="settings-unsaved-dot" aria-hidden="true" />
                  Unsaved changes
                </p>
              ) : null}
              <p className="settings-field-hint mt-2">
                Optional. Stored encrypted on this device and sent only to your server, as a bearer key.
              </p>
              {keySaved && onClearKey ? (
                <div className="mt-2">
                  {removingKey ? (
                    <span className="connector-confirm" role="group" aria-label="Remove the saved API key?">
                      <span>Remove the saved key?</span>
                      <button
                        type="button"
                        className="btn-ghost connector-btn"
                        aria-label="Yes, remove the saved API key"
                        onClick={async () => {
                          await onClearKey()
                          setRemovingKey(false)
                        }}
                      >
                        Yes, remove
                      </button>
                      <button type="button" className="btn-ghost connector-btn" aria-label="No, keep the saved API key" onClick={() => setRemovingKey(false)}>
                        No, keep
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="settings-link-btn" aria-label="Remove the saved API key" onClick={() => setRemovingKey(true)}>
                      Remove saved key
                    </button>
                  )}
                </div>
              ) : null}
            </>
          }
        />
      </div>

      <div className="rerank-field">
        <label htmlFor={ids.model} className="rerank-label">
          {label('customRerankerModel')}
        </label>
        <input
          id={ids.model}
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={200}
          className="input-shadow w-full px-3 py-2.5 text-[13px]"
          placeholder="Leave empty unless your server asks for one"
          {...modelDraft.inputProps}
          aria-describedby={ids.modelHelp}
        />
        <p id={ids.modelHelp} className="rerank-field-note">
          Some servers need a model name, for example BAAI/bge-reranker-base.
        </p>
      </div>

      <div className="rerank-field">
        <span id={ids.formatLabel} className="rerank-label">
          {label('customRerankerFormat')}
        </span>
        <div className="rerank-format">
          <CheckmarkSelect
            value={chosenFormat}
            onChange={(id) => void onChange('customRerankerFormat', normalizeFormat(id))}
            options={FORMAT_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
            menuMinWidth={260}
            aria-labelledby={ids.formatLabel}
          />
        </div>
        <p id={ids.formatHelp} className="rerank-field-note">
          {formatHint}
        </p>
      </div>

      <div className="rerank-test">
        <div className="rerank-test-row">
          <button
            type="button"
            className="btn-ghost px-3.5 py-2 text-xs"
            onClick={onTest}
            disabled={!canTest}
            aria-busy={testing || undefined}
            aria-label="Test your rerank server"
            aria-describedby={ids.note}
          >
            {testing ? 'Testing…' : 'Test'}
          </button>
          <span className="rerank-test-result" role="status" aria-live="polite">
            {testing ? (
              'Contacting your server…'
            ) : test ? (
              <span className={test.state === 'error' ? 'rerank-test-error' : 'rerank-test-ok'}>{test.text}</span>
            ) : last ? (
              <span className={last.ok ? 'rerank-test-last' : 'rerank-test-error'}>{last.text}</span>
            ) : null}
          </span>
        </div>
        <p id={ids.note} className="rerank-field-note">
          {testHint ? `${testHint} ` : ''}
          {SAVE_NOTE}
        </p>
      </div>

      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
    </div>
  )
}
