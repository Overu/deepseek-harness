import { useEffect, useRef, useState } from 'react'
import { collaborationMessage } from './error-message'
import { CollaborationError } from './protocol'
import type { ToolQuote } from './toolRuns'

interface QuoteSession {
  getState(): { active: boolean; canExecute: boolean; version: string }
  quote(): Promise<ToolQuote>
  submit(quote: ToolQuote): Promise<void>
  close(): Promise<void>
  reportError(error: unknown): void
}

/** Quote current inputs and recheck the displayed cost and payer before submission.
 * @param options - The input identity, execution permission and current editor session factory.
 * @returns The matching quote and the controls for retrying or submitting it.
 */
export function useSharedToolQuote(options: {
  quoteKey: string
  enabled: boolean
  prepare?(): Promise<void>
  open(): Promise<QuoteSession>
}) {
  const { quoteKey, enabled, prepare, open } = options
  const [price, setPrice] = useState<{ key: string; quote: ToolQuote }>()
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ key: string; message: string }>()
  const [retryCount, setRetryCount] = useState(0)
  const current = useRef({ prepare, open })
  current.current = { prepare, open }
  const key = JSON.stringify([quoteKey, enabled])
  const currentKey = useRef(key)
  currentKey.current = key
  const live = useRef(true)
  const sending = useRef(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  useEffect(() => {
    let active = true
    setPrice(undefined)
    setFailure(undefined)
    if (!enabled) { setLoading(false); return }
    setLoading(true)
    const timer = setTimeout(() => {
      void (async () => {
        let session: QuoteSession | undefined
        try {
          await current.current.prepare?.()
          if (!active || currentKey.current !== key) return
          session = await current.current.open()
          if (!active || currentKey.current !== key) return
          const quote = await session.quote()
          const state = session.getState()
          if (!active || currentKey.current !== key) return
          if (!state.active || !state.canExecute || state.version !== quote.canvas_version)
            throw new CollaborationError('VERSION_CONFLICT', '画布或编辑权已变化，请重新试算')
          setPrice({ key, quote })
        } catch (error) {
          if (active && currentKey.current === key) setFailure({ key, message: collaborationMessage(error) })
        } finally {
          if (session) await session.close().catch(session.reportError)
          if (active && currentKey.current === key) setLoading(false)
        }
      })()
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [key, enabled, retryCount])

  const displayed = price?.key === key ? price.quote : undefined
  const submit = async () => {
    if (sending.current || !enabled || !displayed?.can_submit) return
    sending.current = true
    setBusy(true); setFailure(undefined)
    let session: QuoteSession | undefined
    try {
      await current.current.prepare?.()
      if (!live.current || currentKey.current !== key) throw new CollaborationError('VERSION_CONFLICT', '画布参数已变化，请重新试算')
      session = await current.current.open()
      if (!live.current || currentKey.current !== key) throw new CollaborationError('VERSION_CONFLICT', '画布参数已变化，请重新试算')
      const quote = await session.quote()
      const state = session.getState()
      if (!live.current || currentKey.current !== key || !state.active || !state.canExecute ||
          state.version !== displayed.canvas_version || quote.canvas_version !== displayed.canvas_version ||
          quote.billing_account_id !== displayed.billing_account_id || quote.pricing_version !== displayed.pricing_version ||
          quote.discounted_points !== displayed.discounted_points || !quote.can_submit)
        throw new CollaborationError('VERSION_CONFLICT', '画布或报价已变化，请重新试算')
      await session.submit(quote)
      if (live.current && currentKey.current === key) setPrice(undefined)
    } catch (error) {
      if (live.current && currentKey.current === key) {
        setPrice(undefined)
        setFailure({ key, message: collaborationMessage(error) })
      }
    } finally {
      if (session) await session.close().catch(session.reportError)
      sending.current = false
      if (live.current) setBusy(false)
    }
  }
  return { displayed, loading, busy, error: failure?.key === key ? failure.message : '', submit,
    retry: () => setRetryCount(value => value + 1) }
}
