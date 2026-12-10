'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Pause, Play, RotateCcw, TriangleAlert } from 'lucide-react'
import PageHeader from '@/components/ui/PageHeader'
import ObsLinkRow from '@/components/dashboard/ObsLinkRow'
import { subathonSecondsLeft } from '@/lib/subathon/timer'
import styles from './subathon.module.css'

type SubathonRow = {
  remaining_seconds: number
  minutes_per_dollar: number
  is_paused: boolean
  ends_at: string | null
}

export default function SubathonPage() {
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [isRunning, setIsRunning] = useState(false)
  const [minutesPerDollar, setMinutesPerDollar] = useState('1')
  const [userId, setUserId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState('')
  const [supabase] = useState(() => createClient())

  const loadTimer = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Sign in to configure your timer.')
      setUserId(user.id)

      const { error: ensureError } = await supabase.rpc('streamkit_ensure_subathon')
      if (ensureError) throw ensureError

      const { data, error: loadError } = await supabase
        .from('subathons')
        .select('remaining_seconds, minutes_per_dollar, is_paused, ends_at')
        .eq('user_id', user.id)
        .maybeSingle()
      if (loadError) throw loadError
      if (!data) throw new Error('Unable to load timer.')

      const timer = data as SubathonRow
      const seconds = subathonSecondsLeft(timer)
      setSecondsLeft(seconds)
      setMinutesPerDollar(String(timer.minutes_per_dollar))
      setIsRunning(!timer.is_paused && seconds > 0)
      setLoadFailed(false)
    } catch (loadError) {
      setLoadFailed(true)
      setError(loadError instanceof Error ? loadError.message : 'Unable to load timer.')
    } finally {
      if (showLoading) setLoading(false)
    }
  }, [supabase])

  useEffect(() => {
    // Loading persisted state is the external synchronization this effect owns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadTimer(true)
  }, [loadTimer])

  useEffect(() => {
    if (!isRunning) return
    const timer = window.setInterval(() => {
      setSecondsLeft((current) => Math.max(0, current - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isRunning])

  const runMutation = useCallback(async (name: string, args: Record<string, unknown> = {}) => {
    if (!userId) return false
    setSaving(true)
    setError('')
    const { error: mutationError } = await supabase.rpc(name, args)
    if (mutationError) {
      setError(mutationError.message || 'Unable to save timer settings.')
      setSaving(false)
      return false
    }
    await loadTimer()
    setSaving(false)
    return true
  }, [loadTimer, supabase, userId])

  useEffect(() => {
    if (isRunning && secondsLeft === 0 && userId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsRunning(false)
      void runMutation('streamkit_set_subathon_paused', { p_paused: true })
    }
  }, [isRunning, secondsLeft, userId, runMutation])

  function formatTime(totalSecs: number) {
    const hrs = Math.floor(totalSecs / 3600)
    const mins = Math.floor((totalSecs % 3600) / 60)
    const secs = totalSecs % 60
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  async function handleAddTime(minutes: number) {
    await runMutation('streamkit_add_subathon_time', { p_minutes: minutes })
  }

  async function handleToggle() {
    const nextRunning = !isRunning
    if (nextRunning && secondsLeft === 0) {
      setError('Add time before starting the countdown.')
      return
    }
    await runMutation('streamkit_set_subathon_paused', { p_paused: !nextRunning })
  }

  async function handleReset() {
    await runMutation('streamkit_reset_subathon')
  }

  async function handleRateBlur() {
    const rate = Number(minutesPerDollar)
    if (!Number.isFinite(rate) || rate <= 0) {
      setError('Minutes per USD must be greater than zero.')
      return
    }
    await runMutation('streamkit_update_subathon_rate', {
      p_minutes_per_dollar: rate,
    })
  }

  if (loading) {
    return <div className={styles.container}><div className={styles.skeleton} /></div>
  }

  return (
    <div className={styles.container}>
      <PageHeader
        eyebrow="Steam Kit // Engagement"
        title="Subathon Timer"
        description="Set and persist your stream countdown."
      />

      <section className={styles.overlayCard} aria-labelledby="subathon-obs-title">
        <div>
          <h2 id="subathon-obs-title">Show the timer in OBS</h2>
          <p>Add this transparent timer as an OBS Browser Source. It follows the saved countdown.</p>
        </div>
        <ObsLinkRow label="Subathon timer" path="/overlay/subathon" />
      </section>

      <div className={styles.grid}>
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>Timer controls & rules</h2>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="mins-per-dollar">Minutes added per USD</label>
            <input
              id="mins-per-dollar"
              type="number"
              min="0.1"
              step="0.5"
              className={styles.input}
              value={minutesPerDollar}
              onChange={(event) => setMinutesPerDollar(event.target.value)}
              onBlur={() => void handleRateBlur()}
              disabled={saving || loadFailed}
            />
          </div>
          <div className={styles.quickAddRow}>
            <span className={styles.quickLabel}>Add time</span>
            <div className={styles.quickAddBtns}>
              <button type="button" className={styles.secondaryBtn} onClick={() => void handleAddTime(5)} disabled={saving || loadFailed}>+5 min</button>
              <button type="button" className={styles.secondaryBtn} onClick={() => void handleAddTime(15)} disabled={saving || loadFailed}>+15 min</button>
              <button type="button" className={styles.secondaryBtn} onClick={() => void handleAddTime(60)} disabled={saving || loadFailed}>+1 hour</button>
            </div>
          </div>
          {error && <p className={styles.error} role="alert"><TriangleAlert size={16} /> {error}</p>}
          <div className={styles.timerActions}>
            <button onClick={() => void handleToggle()} className={isRunning ? styles.secondaryBtn : styles.primaryBtn} disabled={saving || loadFailed}>
              {isRunning ? <><Pause size={16} /> Pause timer</> : <><Play size={16} /> Start timer</>}
            </button>
            <button onClick={() => void handleReset()} className={styles.ghostBtn} disabled={saving || loadFailed}>
              <RotateCcw size={16} /> Reset timer
            </button>
          </div>
        </section>

        <section className={styles.previewCard}>
          <div className={styles.previewHeader}>
            <h2>Timer preview</h2>
            <span className={loadFailed ? styles.badgeError : isRunning ? styles.badgeLive : styles.badgePaused}>
              {loadFailed ? 'Unavailable' : isRunning ? 'Counting down' : 'Paused'}
            </span>
          </div>
          <div className={styles.timerDisplayBox}>
            <span className={styles.timerSubText}>Subathon timer</span>
            <output className={styles.timerClock}>{loadFailed ? '--:--:--' : formatTime(secondsLeft)}</output>
            <span className={styles.ruleNotice}>
              {loadFailed
                ? 'Timer state could not be loaded.'
                : `${minutesPerDollar || '0'} minute${minutesPerDollar === '1' ? '' : 's'} added per USD`}
            </span>
          </div>
        </section>
      </div>
    </div>
  )
}
