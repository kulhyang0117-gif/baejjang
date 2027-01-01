'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import { autoMatch } from '@/lib/matching'
import { parseParticipantText } from '@/lib/parser'
import type { Player, Session, MatchResult, FormRow, Skill, Gender } from '@/lib/types'

const SV: Record<string, number> = { A: 1, B: 2, C: 3 }
const SL: Record<string, string> = { A: 'A조', B: 'B조', C: 'C조' }

// ── Skill preference persistence ─────────────────────────
function getSkillPrefs(): Record<string, Skill> {
  try { return JSON.parse(localStorage.getItem('baejjang_skill_prefs') || '{}') } catch { return {} }
}
function saveSkillPrefs(updates: Record<string, Skill>) {
  try {
    const merged = { ...getSkillPrefs(), ...updates }
    localStorage.setItem('baejjang_skill_prefs', JSON.stringify(merged))
  } catch {}
}

// ── Avatar ───────────────────────────────────────────────
function initColor(name: string, gender: string) {
  const mc = ['#1971c2','#1864ab','#1c7ed6','#2f9e44','#0c8599']
  const fc = ['#c2255c','#a61e4d','#d6336c','#9c36b5','#c92a2a']
  return (gender === 'male' ? mc : fc)[name.charCodeAt(0) % 5]
}
function Avatar({ p, size = 36, cls = '' }: { p: Player; size?: number; cls?: string }) {
  const style = { width: size, height: size }
  if (p.photo) return <img src={p.photo} alt={p.name} style={{ ...style, borderRadius: '50%', objectFit: 'cover' as const, border: '2px solid var(--border)' }} className={cls} />
  return <div className={`av-init ${cls}`} style={{ ...style, background: initColor(p.name, p.gender) }}>{p.name[0]}</div>
}

// ── Main Component ────────────────────────────────────────
export default function Page() {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [session, setSession] = useState<Session | null>(null)
  const [formRows, setFormRows] = useState<FormRow[]>([])
  const [players, setPlayers] = useState<Player[]>([])
  const [matchHistory, setMatchHistory] = useState<string[][]>([])
  const [roundNum, setRoundNum] = useState(0)
  const [result, setResult] = useState<MatchResult | null>(null)
  const [activeTab, setActiveTab] = useState<0 | 1 | 2>(0)
  const [textPaste, setTextPaste] = useState('')
  const [manualCount, setManualCount] = useState(8)
  const [manualRows, setManualRows] = useState<FormRow[]>([])
  const [today, setToday] = useState('')
  const [ocrRunning, setOcrRunning] = useState(false)
  const [ocrPct, setOcrPct] = useState(0)
  const [ocrMsg, setOcrMsg] = useState('')
  const [ocrNotice, setOcrNotice] = useState<{ type: 'success' | 'warning' | 'error'; msg: string } | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [showLogin, setShowLogin] = useState(false)
  const [loginId, setLoginId] = useState('')
  const [loginPw, setLoginPw] = useState('')
  const [loginErr, setLoginErr] = useState('')
  const [swapSelections, setSwapSelections] = useState<Array<{matchNumber: number; team: 1|2; playerId: string}>>([])

  const [doneGames, setDoneGames] = useState<Set<number>>(() => {
    if (typeof window === 'undefined') return new Set()
    const date = new Date().toISOString().split('T')[0]
    const saved = localStorage.getItem(`baejjang_done_${date}`)
    return saved ? new Set<number>(JSON.parse(saved)) : new Set<number>()
  })

  // ── Admin session ──────────────────────────────────────
  useEffect(() => {
    setIsAdmin(localStorage.getItem('baejjang_admin') === '1')
  }, [])

  // ── Date ──────────────────────────────────────────────
  useEffect(() => {
    const d = new Date()
    const days = ['일','월','화','수','목','금','토']
    setToday(`${d.getFullYear()}년 ${d.getMonth()+1}월 ${d.getDate()}일 ${days[d.getDay()]}요일`)
  }, [])

  // ── Mount: cleanup + load session ─────────────────────
  useEffect(() => {
    // 7일 이전 데이터 자동 삭제 (앱 레벨)
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 7)
    supabase.from('sessions').delete().lt('created_at', cutoff.toISOString()).then()
    loadSession()
  }, [])

  // ── Clipboard paste (Ctrl+V) ──────────────────────────
  useEffect(() => {
    const handle = (e: ClipboardEvent) => {
      if (step !== 1 || activeTab !== 0) return
      const item = Array.from(e.clipboardData?.items ?? []).find(i => i.type.startsWith('image/'))
      if (item) { e.preventDefault(); const f = item.getAsFile(); if (f) runOCR(f) }
    }
    document.addEventListener('paste', handle)
    return () => document.removeEventListener('paste', handle)
  }, [step, activeTab]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Build MatchResult from DB rows (전체 누적) ─────────
  function buildResultFromDB(dbH: any[], allPlayers: Player[]): MatchResult | null {
    if (!dbH?.length) return null
    let gameNum = 1
    const allMatches: any[] = []
    const sorted = [...dbH].sort((a, b) => a.round_num - b.round_num)
    for (const h of sorted) {
      const half = Math.floor(h.player_ids.length / 2)
      const team1 = h.player_ids.slice(0, half).map((id: string) => allPlayers.find(p => p.id === id)).filter(Boolean) as Player[]
      const team2 = h.player_ids.slice(half).map((id: string) => allPlayers.find(p => p.id === id)).filter(Boolean) as Player[]
      if (team1.length && team2.length)
        allMatches.push({ number: gameNum++, type: h.game_type, team1, team2, bal: 0, repeated: false, dbId: h.id })
    }
    if (!allMatches.length) return null
    const maxRound = Math.max(...dbH.map((h: any) => h.round_num))
    const latestIds = new Set(dbH.filter((h: any) => h.round_num === maxRound).flatMap((h: any) => h.player_ids as string[]))
    return { matches: allMatches, remaining: allPlayers.filter(p => !latestIds.has(p.id)) }
  }

  // ── Load today's session ──────────────────────────────
  async function loadSession() {
    const date = new Date().toISOString().split('T')[0]
    const { data: sess } = await supabase.from('sessions').select('*').eq('date', date).single()
    if (!sess) return
    setSession(sess)
    const { data: dbP } = await supabase.from('players').select('*').eq('session_id', sess.id).order('sort_order')
    const { data: dbH } = await supabase.from('match_history').select('*').eq('session_id', sess.id).order('created_at')
    if (dbP?.length) { setPlayers(dbP); setStep(3) }
    if (dbH?.length) {
      setMatchHistory(dbH.map((h: any) => [...h.player_ids].sort()))
      const rn = Math.max(...dbH.map((h: any) => h.round_num))
      setRoundNum(rn)
      if (dbP?.length) { const r = buildResultFromDB(dbH, dbP); if (r) setResult(r) }
    }
  }

  // ── Realtime sync ─────────────────────────────────────
  useEffect(() => {
    if (!session?.id) return
    const sessId = session.id
    const ch = supabase.channel(`baejjang-${sessId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'match_history', filter: `session_id=eq.${sessId}` }, async () => {
        const [{ data: dbP }, { data: dbH }] = await Promise.all([
          supabase.from('players').select('*').eq('session_id', sessId).order('sort_order'),
          supabase.from('match_history').select('*').eq('session_id', sessId).order('created_at')
        ])
        if (dbP) setPlayers(dbP)
        if (dbH?.length) {
          setMatchHistory(dbH.map((h: any) => [...h.player_ids].sort()))
          const rn = Math.max(...dbH.map((h: any) => h.round_num))
          setRoundNum(rn); setStep(3)
          if (dbP) { const r = buildResultFromDB(dbH, dbP); if (r) setResult(r) }
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'players', filter: `session_id=eq.${sessId}` }, (payload: any) => {
        setPlayers(prev => prev.map(p => p.id === payload.new.id ? { ...p, ...payload.new } : p))
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'match_history', filter: `session_id=eq.${sessId}` }, async () => {
        const [{ data: dbP }, { data: dbH }] = await Promise.all([
          supabase.from('players').select('*').eq('session_id', sessId).order('sort_order'),
          supabase.from('match_history').select('*').eq('session_id', sessId).order('created_at')
        ])
        if (dbP) setPlayers(dbP)
        if (dbH?.length) {
          setMatchHistory(dbH.map((h: any) => [...h.player_ids].sort()))
          const rn = Math.max(...dbH.map((h: any) => h.round_num))
          setRoundNum(rn)
          if (dbP) { const r = buildResultFromDB(dbH, dbP); if (r) setResult(r) }
        }
        setSwapSelections([])
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [session?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Go to step 2 ──────────────────────────────────────
  function goToStep2(parsed: Array<{ name: string; gender: Gender; skill?: Skill }>) {
    const prefs = getSkillPrefs()
    setFormRows(parsed.map((p, i) => ({ tempId: Date.now() + i, name: p.name, gender: p.gender, skill: p.skill ?? prefs[p.name] ?? 'B', photo: null })))
    setStep(2)
  }

  // ── Confirm step 2 → Supabase ─────────────────────────
  async function confirmRegistration() {
    const valid = formRows.filter(r => r.name.trim())
    if (!valid.length) { alert('참여자가 없습니다.'); return }
    saveSkillPrefs(Object.fromEntries(valid.map(r => [r.name.trim(), r.skill])))
    const date = new Date().toISOString().split('T')[0]
    let sessId = session?.id
    if (!sessId) {
      const { data: ex } = await supabase.from('sessions').select('id').eq('date', date).single()
      if (ex) { sessId = ex.id }
      else {
        const { data: ns, error } = await supabase.from('sessions').insert({ date }).select().single()
        if (error || !ns) { alert('세션 생성 실패: ' + error?.message); return }
        sessId = ns.id; setSession(ns)
      }
    }
    const { data: np, error } = await supabase.from('players').insert(
      valid.map((r, i) => ({ session_id: sessId, name: r.name.trim(), gender: r.gender, skill: r.skill, games_played: 0, arrived: false, photo: r.photo, sort_order: i }))
    ).select()
    if (error || !np) { alert('저장 실패: ' + error?.message); return }
    setPlayers(np); setMatchHistory([]); setRoundNum(0); setResult(null); setStep(3)
  }

  // ── Player actions ────────────────────────────────────
  async function toggleArrived(id: string) {
    const p = players.find(x => x.id === id); if (!p) return
    const arrived = !p.arrived
    await supabase.from('players').update({ arrived }).eq('id', id)
    setPlayers(prev => prev.map(x => x.id === id ? { ...x, arrived } : x))
  }
  async function cycleSkill(id: string) {
    const p = players.find(x => x.id === id); if (!p) return
    const skill: Skill = p.skill === 'A' ? 'B' : p.skill === 'B' ? 'C' : 'A'
    await supabase.from('players').update({ skill }).eq('id', id)
    setPlayers(prev => prev.map(x => x.id === id ? { ...x, skill } : x))
  }
  async function kickPlayer(id: string) {
    await supabase.from('players').delete().eq('id', id)
    setPlayers(prev => prev.filter(x => x.id !== id)); setResult(null)
  }

  // ── Match generation ──────────────────────────────────
  function getPool() { const a = players.filter(p => p.arrived); return a.length >= 4 ? a : [...players] }

  async function doMatch(newRound = true) {
    const pool = getPool(); if (pool.length < 4) { alert('최소 4명이 필요합니다.'); return }
    const rn = newRound ? roundNum + 1 : roundNum; if (newRound) setRoundNum(rn)
    const r = autoMatch(pool, matchHistory)
    // Save to Supabase
    if (session?.id) {
      await supabase.from('match_history').insert(r.matches.map(m => ({
        session_id: session.id,
        player_ids: [...m.team1.map(p => p.id), ...m.team2.map(p => p.id)],
        game_type: m.type, round_num: rn
      })))
      for (const m of r.matches)
        for (const p of [...m.team1, ...m.team2])
          await supabase.from('players').update({ games_played: (p.games_played || 0) + 1 }).eq('id', p.id)
    }
    // Update local state - 누적 게임 번호로 이어붙이기
    const baseNum = result?.matches.length ?? 0
    const newMatches = r.matches.map((m, i) => ({ ...m, number: baseNum + i + 1 }))
    setMatchHistory(prev => [...prev, ...r.matches.map(m => [...m.team1, ...m.team2].map(p => p.id).sort())])
    const updated = [...players]
    for (const m of r.matches)
      for (const mp of [...m.team1, ...m.team2]) {
        const idx = updated.findIndex(p => p.id === mp.id)
        if (idx !== -1) updated[idx] = { ...updated[idx], games_played: updated[idx].games_played + 1 }
      }
    setPlayers(updated)
    setResult({ matches: [...(result?.matches ?? []), ...newMatches], remaining: r.remaining })
    setRoundNum(rn)
    setSwapSelections([])
  }

  function toggleSwapPlayer(matchNumber: number, team: 1|2, playerId: string) {
    setSwapSelections(prev => {
      const idx = prev.findIndex(s => s.matchNumber === matchNumber && s.team === team && s.playerId === playerId)
      if (idx !== -1) return prev.filter((_, i) => i !== idx)
      return [...prev, { matchNumber, team, playerId }].slice(-2)
    })
  }

  async function executeSwap() {
    if (swapSelections.length !== 2 || !result) return
    const [selA, selB] = swapSelections
    const matchA = result.matches.find(m => m.number === selA.matchNumber)
    const matchB = result.matches.find(m => m.number === selB.matchNumber)
    if (!matchA || !matchB) return
    const playerA = (selA.team === 1 ? matchA.team1 : matchA.team2).find(p => p.id === selA.playerId)
    const playerB = (selB.team === 1 ? matchB.team1 : matchB.team2).find(p => p.id === selB.playerId)
    if (!playerA || !playerB) return

    const newMatches = result.matches.map(m => {
      if (m.number !== selA.matchNumber && m.number !== selB.matchNumber) return m
      let team1 = [...m.team1]
      let team2 = [...m.team2]
      if (m.number === selA.matchNumber) {
        if (selA.team === 1) team1 = team1.map(p => p.id === selA.playerId ? playerB : p)
        else team2 = team2.map(p => p.id === selA.playerId ? playerB : p)
      }
      if (m.number === selB.matchNumber) {
        if (selB.team === 1) team1 = team1.map(p => p.id === selB.playerId ? playerA : p)
        else team2 = team2.map(p => p.id === selB.playerId ? playerA : p)
      }
      return { ...m, team1, team2 }
    })

    setResult({ ...result, matches: newMatches })
    setSwapSelections([])

    if (session?.id) {
      const updA = newMatches.find(m => m.number === selA.matchNumber)!
      if (updA.dbId) {
        await supabase.from('match_history').update({
          player_ids: [...updA.team1.map(p => p.id), ...updA.team2.map(p => p.id)]
        }).eq('id', updA.dbId)
      }
      if (selA.matchNumber !== selB.matchNumber) {
        const updB = newMatches.find(m => m.number === selB.matchNumber)!
        if (updB.dbId) {
          await supabase.from('match_history').update({
            player_ids: [...updB.team1.map(p => p.id), ...updB.team2.map(p => p.id)]
          }).eq('id', updB.dbId)
        }
      }
    }
  }

  async function resetHistory() {
    if (!confirm('히스토리와 참여 횟수를 초기화합니다. 계속할까요?')) return
    if (session?.id) {
      await supabase.from('match_history').delete().eq('session_id', session.id)
      await supabase.from('players').update({ games_played: 0 }).eq('session_id', session.id)
    }
    setMatchHistory([]); setRoundNum(0); setResult(null)
    setPlayers(prev => prev.map(p => ({ ...p, games_played: 0 })))
  }

  // ── Admin login/logout ────────────────────────────────
  function toggleDone(num: number) {
    setDoneGames(prev => {
      const next = new Set(prev)
      next.has(num) ? next.delete(num) : next.add(num)
      const date = new Date().toISOString().split('T')[0]
      localStorage.setItem(`baejjang_done_${date}`, JSON.stringify([...next]))
      return next
    })
  }

  function doLogin() {
    if (loginId === 'baejjang' && loginPw === '0033') {
      localStorage.setItem('baejjang_admin', '1')
      setIsAdmin(true); setShowLogin(false); setLoginErr(''); setLoginId(''); setLoginPw('')
    } else {
      setLoginErr('아이디 또는 비밀번호가 올바르지 않습니다.')
    }
  }
  function doLogout() {
    localStorage.removeItem('baejjang_admin')
    setIsAdmin(false)
  }

  async function startOver() {
    if (!confirm('새 게임을 시작합니다. 오늘 데이터가 삭제됩니다. 계속할까요?')) return
    if (session?.id) await supabase.from('sessions').delete().eq('id', session.id)
    setPlayers([]); setMatchHistory([]); setRoundNum(0); setResult(null)
    setSession(null); setFormRows([]); setStep(1); setActiveTab(0)
  }

  // ── OCR ───────────────────────────────────────────────
  const runOCR = useCallback(async (file: File) => {
    setOcrRunning(true); setOcrPct(5); setOcrMsg('분석 준비 중...'); setOcrNotice(null)

    // 1) Native TextDetector (Android Chrome)
    if ('TextDetector' in window) {
      try {
        setOcrMsg('텍스트 인식 중...'); setOcrPct(40)
        const det = new (window as any).TextDetector()
        const url = URL.createObjectURL(file)
        const img = Object.assign(new Image(), { src: url })
        await new Promise<void>((ok, fail) => { img.onload = () => ok(); img.onerror = fail })
        const hits = await det.detect(img)
        URL.revokeObjectURL(url)
        if (hits.length > 0) {
          const raw = hits.map((h: any) => h.rawValue).join('\n')
          const parsed = parseParticipantText(raw)
          setOcrRunning(false)
          if (parsed.length > 0) { setOcrNotice({ type: 'success', msg: `✅ ${parsed.length}명 자동 인식 완료!` }); setTimeout(() => goToStep2(parsed), 800); return }
        }
      } catch { /* fall through */ }
    }

    // 2) Tesseract.js (Vercel/HTTPS에서 완전히 작동)
    try {
      setOcrMsg('OCR 엔진 로딩 중...'); setOcrPct(10)
      const { createWorker } = await import('tesseract.js')
      const worker = await createWorker('kor', 1, {
        logger: (m: any) => {
          if (m.status === 'recognizing text') { setOcrPct(30 + Math.round(m.progress * 55)); setOcrMsg('텍스트 인식 중...') }
          else if (m.status === 'loading language traineddata') { setOcrMsg('한국어 데이터 로딩 중... (최초 1회)'); setOcrPct(15) }
        }
      })
      setOcrPct(25); setOcrMsg('이미지 분석 중...')
      const { data: { text } } = await worker.recognize(file)
      await worker.terminate()
      const parsed = parseParticipantText(text)
      setOcrRunning(false)
      if (parsed.length > 0) { setOcrNotice({ type: 'success', msg: `✅ ${parsed.length}명 자동 인식 완료!` }); setTimeout(() => goToStep2(parsed), 800) }
      else { setTextPaste(text); setActiveTab(1); setOcrNotice({ type: 'warning', msg: '이름/성별 추출 실패. 텍스트를 "텍스트 붙여넣기" 탭에 채웠습니다.' }) }
    } catch (err: any) {
      setOcrRunning(false); setOcrNotice({ type: 'error', msg: `인식 실패: ${err?.message ?? err}` })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Paste parse ───────────────────────────────────────
  function parsePasted() {
    if (!textPaste.trim()) { alert('텍스트를 붙여넣어 주세요.'); return }
    const p = parseParticipantText(textPaste)
    if (!p.length) { alert('참여자를 인식하지 못했습니다.\n형식: 이름 지역 연도 남/여'); return }
    goToStep2(p)
  }

  // ── Manual form ───────────────────────────────────────
  const mkRow = (): FormRow => ({ tempId: Date.now() + Math.random(), name: '', gender: 'male', skill: 'B', photo: null })
  function initManual(n: number) { setManualRows(Array.from({ length: n }, mkRow)) }
  function updManual(id: number, ch: Partial<FormRow>) {
    setManualRows(prev => prev.map(r => {
      if (r.tempId !== id) return r
      const updated = { ...r, ...ch }
      // 이름이 변경됐을 때 저장된 구력 자동 적용 (사용자가 아직 구력을 명시 변경하지 않은 경우)
      if (ch.name !== undefined) {
        const pref = getSkillPrefs()[ch.name.trim()]
        if (pref) updated.skill = pref
      }
      return updated
    }))
  }
  function submitManual() {
    const v = manualRows.filter(r => r.name.trim()); if (!v.length) { alert('이름을 입력해 주세요.'); return }
    goToStep2(v)
  }

  // ── Render helpers ────────────────────────────────────
  const arrivedCount = players.filter(p => p.arrived).length
  const matchPool = getPool()
  const typeClass: Record<string, string> = { '남자복식': 'mt-male', '여자복식': 'mt-female', '혼합복식': 'mt-mixed', '3남1여': 'mt-other', '1남3여': 'mt-other' }
  const balLabel = (b: number) => b === 0 ? '⚖️ 완벽균형' : b === 1 ? '✅ 균형' : '⚠️ 주의'

  // ── JSX ───────────────────────────────────────────────
  return (
    <div>
      {/* OCR Overlay */}
      {ocrRunning && (
        <div className="ocr-overlay">
          <div className="ocr-box">
            <div className="ocr-icon">🔍</div>
            <div className="ocr-status-txt">{ocrMsg}</div>
            <div className="prog-wrap"><div className="prog-bar" style={{ width: `${ocrPct}%` }} /></div>
            <div className="ocr-hint">카카오톡 투표 화면을 인식합니다<br />처음 사용 시 언어 데이터 다운로드 (~10MB)</div>
          </div>
        </div>
      )}

      {/* Login Modal */}
      {showLogin && (
        <div className="login-overlay" onClick={() => setShowLogin(false)}>
          <div className="login-box" onClick={e => e.stopPropagation()}>
            <div className="login-title">🔐 관리자 로그인</div>
            <input className="login-input" placeholder="아이디" value={loginId} onChange={e => setLoginId(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doLogin()} autoComplete="username" />
            <input className="login-input" type="password" placeholder="비밀번호" value={loginPw} onChange={e => setLoginPw(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doLogin()} autoComplete="current-password" />
            {loginErr && <div className="login-err">{loginErr}</div>}
            <div style={{ display:'flex', gap:8, marginTop:4 }}>
              <button className="btn btn-ghost" style={{ flex:1 }} onClick={() => setShowLogin(false)}>취소</button>
              <button className="btn btn-gold" style={{ flex:1 }} onClick={doLogin}>로그인</button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="header">
        <div className="header-row">
          <span className="shuttle left">🏸</span>
          <div className="title-kor">배짱이</div>
          <span className="shuttle right">🏸</span>
        </div>
        <div className="title-eng">BAEJJANG — BADMINTON MATCHING DASHBOARD</div>
        <div className="date-chip">{today}</div>
        <div style={{ marginTop:10 }}>
          {isAdmin
            ? <button className="btn btn-ghost btn-sm" onClick={doLogout} style={{ fontSize:'0.75rem', padding:'4px 14px' }}>관리자 로그아웃</button>
            : <button className="btn btn-ghost btn-sm" onClick={() => setShowLogin(true)} style={{ fontSize:'0.75rem', padding:'4px 14px', opacity:0.5 }}>관리자</button>
          }
        </div>
      </header>

      {/* ── STEP 1: Registration (관리자 전용) ── */}
      {step === 1 && !isAdmin && (
        <div className="card" style={{ textAlign:'center', padding:'48px 24px' }}>
          <div style={{ fontSize:'3rem', marginBottom:16 }}>🏸</div>
          <div style={{ fontSize:'1.1rem', fontWeight:700, color:'var(--accent)', marginBottom:8 }}>게임 매칭 대기 중입니다.</div>
          <div style={{ fontSize:'0.85rem', color:'var(--muted)' }}>관리자가 매칭을 시작하면 결과가 여기에 표시됩니다.</div>
        </div>
      )}
      {step === 1 && isAdmin && (
        <div className="card">
          <div className="card-title">📋 금일 참여 인원 등록</div>
          <div className="method-tabs">
            {(['📸 사진 자동 등록', '📋 텍스트 붙여넣기', '✏️ 직접 입력'] as const).map((lbl, i) => (
              <button key={i} className={`method-tab${activeTab === i ? ' active' : ''}`} onClick={() => setActiveTab(i as 0|1|2)}>{lbl}</button>
            ))}
          </div>

          {/* Tab 0: OCR */}
          {activeTab === 0 && (
            <div>
              <div className="upload-zone"
                onClick={() => document.getElementById('ocr-file')?.click()}
                onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('drag-over') }}
                onDragLeave={e => e.currentTarget.classList.remove('drag-over')}
                onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('drag-over'); const f = e.dataTransfer.files[0]; if (f) runOCR(f) }}
              >
                <div className="upload-icon">📸</div>
                <div className="upload-title">카카오톡 투표 현황 화면 캡처 업로드</div>
                <div className="upload-sub">클릭하거나 파일을 드래그하세요 · 클립보드 사진은 Ctrl+V</div>
                <div className="upload-hint">사진 속 텍스트를 자동 인식합니다</div>
                <input id="ocr-file" type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; if (f) runOCR(f); e.target.value = '' }} />
              </div>
              {ocrNotice && <div className={`ocr-notice ocr-notice-${ocrNotice.type}`}>{ocrNotice.msg}</div>}
            </div>
          )}

          {/* Tab 1: Text paste */}
          {activeTab === 1 && (
            <div>
              <div className="kakao-guide">
                <div className="guide-title">📱 카카오톡에서 복사하는 방법</div>
                <div className="guide-steps">
                  {['카카오 투표 현황 화면 열기','이름 목록 텍스트를 길게 눌러서 선택','복사','아래 입력창에 붙여넣기 (Ctrl+V)'].map((s, i) => (
                    <div key={i} className="guide-step"><span className="step-num">{i+1}</span>{s}</div>
                  ))}
                </div>
                <div className="guide-example">
                  자동 인식: 각 줄의 <b>첫 단어 = 이름</b>, 마지막 <b>남 / 여 = 성별</b><br />
                  <span className="guide-ex-items">
                    <span>영수 ○○ 96 <b className="col-m">남</b></span>
                    <span>철수 ○○ 98 <b className="col-m">남</b></span>
                    <span>홍길동 ○○ 95 <b className="col-m">남</b></span>
                  </span>
                </div>
              </div>
              <textarea className="text-paste-area"
                placeholder={'카카오톡 투표 현황 텍스트를 여기에 붙여넣으세요\n\n예시)\n영수 ○○ 96 남\n철수 ○○ 98 남\n홍길동 ○○ 95 남\n영희 ○○ 97 여'}
                value={textPaste} onChange={e => setTextPaste(e.target.value)} rows={8} />
              <div className="action-bar" style={{ marginTop: 12 }}>
                <button className="btn btn-gold" onClick={parsePasted} style={{ flex: 1, padding: 14, fontSize: '1rem', borderRadius: 12 }}>✓ 명단 자동 등록</button>
              </div>
            </div>
          )}

          {/* Tab 2: Manual */}
          {activeTab === 2 && (
            <div>
              {!manualRows.length ? (
                <div className="count-row">
                  <span className="count-label">참여 인원:</span>
                  <div className="count-ctrl">
                    <button onClick={() => setManualCount(c => Math.max(1, c-1))}>−</button>
                    <input type="number" value={manualCount} min={1} max={40} onChange={e => setManualCount(Number(e.target.value))} />
                    <button onClick={() => setManualCount(c => Math.min(40, c+1))}>+</button>
                  </div>
                  <button className="btn btn-gold" onClick={() => initManual(manualCount)}>다음</button>
                </div>
              ) : (
                <div>
                  <div className="reg-grid">
                    {manualRows.map((r, i) => (
                      <div key={r.tempId} className="reg-row">
                        <span className="reg-num">{i+1}</span>
                        <div className="photo-slot-ph">👤</div>
                        <input className="reg-name" placeholder={`이름 ${i+1}`} value={r.name} onChange={e => updManual(r.tempId, { name: e.target.value })} />
                        <div className="gender-tog">
                          <button className={r.gender === 'male' ? 'on-m' : ''} onClick={() => updManual(r.tempId, { gender: 'male' })}>♂ 남</button>
                          <button className={r.gender === 'female' ? 'on-f' : ''} onClick={() => updManual(r.tempId, { gender: 'female' })}>♀ 여</button>
                        </div>
                        <div className="skill-tog">
                          {(['A','B','C'] as const).map(s => <button key={s} className={r.skill === s ? `on-${s.toLowerCase()}` : ''} onClick={() => updManual(r.tempId, { skill: s })}>{s}조</button>)}
                        </div>
                        <button className="btn btn-icon btn-ghost" onClick={() => setManualRows(prev => prev.filter(x => x.tempId !== r.tempId))}>✕</button>
                      </div>
                    ))}
                  </div>
                  <div className="action-bar" style={{ marginTop: 16 }}>
                    <button className="btn btn-ghost" onClick={() => setManualRows(prev => [...prev, mkRow()])}>+ 추가</button>
                    <button className="btn btn-gold" onClick={submitManual} style={{ flex: 1 }}>다음 단계 →</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── STEP 2: Review (관리자 전용) ── */}
      {step === 2 && isAdmin && (
        <div className="card">
          <div className="card-title">✅ 참여자 확인 ({formRows.length}명)</div>
          <div className="reg-grid">
            {formRows.map((r, i) => (
              <div key={r.tempId} className="reg-row">
                <span className="reg-num">{i+1}</span>
                <div className="photo-slot-ph">👤</div>
                <input className="reg-name" value={r.name}
                  onChange={e => setFormRows(prev => prev.map(x => x.tempId === r.tempId ? { ...x, name: e.target.value } : x))} />
                <div className="gender-tog">
                  {(['male','female'] as const).map(g => (
                    <button key={g} className={r.gender === g ? (g === 'male' ? 'on-m' : 'on-f') : ''}
                      onClick={() => setFormRows(prev => prev.map(x => x.tempId === r.tempId ? { ...x, gender: g } : x))}>
                      {g === 'male' ? '♂ 남' : '♀ 여'}
                    </button>
                  ))}
                </div>
                <div className="skill-tog">
                  {(['A','B','C'] as const).map(s => (
                    <button key={s} className={r.skill === s ? `on-${s.toLowerCase()}` : ''}
                      onClick={() => {
                        setFormRows(prev => prev.map(x => x.tempId === r.tempId ? { ...x, skill: s } : x))
                        if (r.name.trim()) saveSkillPrefs({ [r.name.trim()]: s })
                      }}>{s}조</button>
                  ))}
                </div>
                <button className="btn btn-icon btn-ghost" onClick={() => setFormRows(prev => prev.filter(x => x.tempId !== r.tempId))}>✕</button>
              </div>
            ))}
          </div>
          <div className="action-bar" style={{ marginTop: 20 }}>
            <button className="btn btn-ghost" onClick={() => setStep(1)}>← 뒤로</button>
            <button className="btn btn-ghost" onClick={() => setFormRows(prev => [...prev, { tempId: Date.now(), name: '', gender: 'male', skill: 'B', photo: null }])}>+ 추가</button>
            <button className="btn btn-gold" onClick={confirmRegistration} style={{ flex: 1 }}>등록 완료 ({formRows.length}명) →</button>
          </div>
        </div>
      )}

      {/* ── STEP 3: Dashboard ── */}
      {step === 3 && (
        <>
          {/* Participants (관리자 전용) */}
          {isAdmin && <div className="card">
            <div className="card-title">👥 오늘의 참여자</div>
            <div className="stats-row">
              {[
                [players.length,'총 참여자','var(--accent)'],
                [players.filter(p=>p.gender==='male').length,'남자','var(--male)'],
                [players.filter(p=>p.gender==='female').length,'여자','var(--female)'],
                [players.filter(p=>p.skill==='A').length,'A조','var(--grade-a)'],
                [players.filter(p=>p.skill==='B').length,'B조','var(--grade-b)'],
                [players.filter(p=>p.skill==='C').length,'C조','var(--grade-c)'],
                [arrivedCount,'도착','#69db7c'],
                [Math.floor(matchPool.length/4),'예상게임','var(--success)'],
              ].map(([v,l,c]) => (
                <div key={l as string} className="stat-box">
                  <div className="stat-val" style={{ color: c as string }}>{v as number}</div>
                  <div className="stat-lbl">{l as string}</div>
                </div>
              ))}
            </div>
            <table className="ptable">
              <thead><tr>
                <th style={{ width: 44 }}></th>
                <th>#</th><th>이름</th><th>성별</th>
                <th>급수 <span style={{ fontWeight: 400, fontSize: '0.68rem', color: 'var(--muted)' }}>(클릭 변경)</span></th>
                <th>도착</th><th>제외</th>
              </tr></thead>
              <tbody>
                {players.map((p, i) => (
                  <tr key={p.id} className={p.arrived ? 'row-arrived' : ''}>
                    <td><Avatar p={p} size={36} /></td>
                    <td style={{ color: 'var(--muted)', fontWeight: 600 }}>{i+1}</td>
                    <td style={{ fontWeight: 700 }}>{p.name}</td>
                    <td><span className={`chip chip-${p.gender === 'male' ? 'm' : 'f'}`}>{p.gender === 'male' ? '♂ 남' : '♀ 여'}</span></td>
                    <td><span className={`chip chip-${p.skill.toLowerCase()} skill-cycle`} onClick={() => cycleSkill(p.id)} title="클릭: A→B→C">{SL[p.skill]} ▸</span></td>
                    <td><button className={`btn-arrive${p.arrived ? ' arrived' : ''}`} onClick={() => toggleArrived(p.id)}>{p.arrived ? '✓ 도착' : '도착'}</button></td>
                    <td><button className="btn btn-danger" onClick={() => kickPlayer(p.id)}>제외</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="action-bar">
              <button className="btn btn-ghost" onClick={startOver}>새 게임</button>
              <button className="btn btn-green" onClick={() => doMatch(true)} style={{ flex: 1 }}>
                🏸 매칭 시작{arrivedCount >= 4 ? ` (도착 ${arrivedCount}명)` : ''}
              </button>
            </div>
          </div>}

          {/* 일반 사용자: 매칭 대기 중 메시지 */}
          {!result && !isAdmin && (
            <div className="card" style={{ textAlign:'center', padding:'48px 24px' }}>
              <div style={{ fontSize:'3rem', marginBottom:16 }}>🏸</div>
              <div style={{ fontSize:'1.1rem', fontWeight:700, color:'var(--accent)', marginBottom:8 }}>게임 매칭 대기 중입니다.</div>
              <div style={{ fontSize:'0.85rem', color:'var(--muted)' }}>관리자가 매칭을 시작하면 결과가 여기에 자동으로 표시됩니다.</div>
            </div>
          )}

          {/* Match results */}
          {result && (
            <div className="card">
              <div className="card-title">🏆 게임 매칭 결과</div>
              <div className="round-badge">🏆 라운드 {roundNum} &nbsp;·&nbsp; 누적 {matchHistory.length}경기</div>
              <div className="history-info">🔀 게임 타입 무작위 &nbsp;|&nbsp; ⚖️ 참여 횟수 균등 &nbsp;|&nbsp; ✋ 동일 조합 회피</div>
              {/* Stats */}
              {(() => {
                const tc: Record<string,number> = { '남자복식':0,'혼합복식':0,'여자복식':0,'기타':0 }
                result.matches.forEach(m => { tc[m.type] != null ? tc[m.type]++ : tc['기타']++ })
                return (
                  <div className="stats-row" style={{ marginBottom: 20 }}>
                    {[
                      [result.matches.length,'총 게임','var(--success)'],
                      [tc['남자복식'],'남자복식','var(--male)'],
                      [tc['혼합복식'],'혼합복식','#cc5de8'],
                      [tc['여자복식'],'여자복식','var(--female)'],
                      ...(tc['기타'] > 0 ? [[tc['기타'],'기타','#ffa94d']] : []),
                    ].map(([v,l,c]) => (
                      <div key={l as string} className="stat-box">
                        <div className="stat-val" style={{ color: c as string }}>{v as number}</div>
                        <div className="stat-lbl">{l as string}</div>
                      </div>
                    ))}
                  </div>
                )
              })()}
              {/* Swap bar (admin only) */}
              {isAdmin && (
                <div className="swap-bar">
                  <span className="swap-hint">
                    {swapSelections.length === 0 && '선수를 클릭해 자리를 바꿀 수 있습니다'}
                    {swapSelections.length === 1 && '✔ 1명 선택됨 — 바꿀 상대를 선택하세요'}
                    {swapSelections.length === 2 && '✔ 2명 선택 완료 — 바꾸기를 누르세요'}
                  </span>
                  {swapSelections.length > 0 && (
                    <div style={{ display:'flex', gap:8 }}>
                      <button className="btn btn-ghost btn-sm" onClick={() => setSwapSelections([])}>취소</button>
                      {swapSelections.length === 2 && (
                        <button className="btn btn-gold btn-sm" onClick={executeSwap}>🔄 바꾸기</button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {/* Match cards */}
              <div className="match-list">
                {result.matches.map(m => (
                  <div key={m.number} className={`mcard${doneGames.has(m.number) ? ' mcard-done' : ''}`}>
                    <div className="mcard-head">
                      <span className="mgame-num">🏸 게임 {m.number}{m.repeated && <span className="repeat-warn">⚠️반복</span>}</span>
                      <span className={`mtype ${typeClass[m.type] || 'mt-other'}`}>{m.type}</span>
                      <button className={`btn-done${doneGames.has(m.number) ? ' done' : ''}`} onClick={() => toggleDone(m.number)}>
                        {doneGames.has(m.number) ? '✓ 완료' : '완료'}
                      </button>
                    </div>
                    <div className="mcard-body">
                      <div className="team-box">
                        <div className="team-lbl">팀 1</div>
                        {m.team1.map(p => {
                          const isSel = swapSelections.some(s => s.matchNumber === m.number && s.team === 1 && s.playerId === p.id)
                          return (
                            <div key={p.id}
                              className={`team-player${isAdmin ? ' player-swappable' : ''}${isSel ? ' player-selected' : ''}`}
                              onClick={isAdmin ? () => toggleSwapPlayer(m.number, 1, p.id) : undefined}
                            >
                              <div className="team-player-left">
                                <Avatar p={p} size={28} cls="av-sm-init" />
                                <span className="pname">{p.name}</span>
                              </div>
                              <div className="pbadges">
                                <span className={`chip chip-${p.gender==='male'?'m':'f'}`} style={{ fontSize:'0.72rem',padding:'2px 7px' }}>{p.gender==='male'?'♂':'♀'}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      <div className="vs-txt">VS</div>
                      <div className="team-box">
                        <div className="team-lbl">팀 2</div>
                        {m.team2.map(p => {
                          const isSel = swapSelections.some(s => s.matchNumber === m.number && s.team === 2 && s.playerId === p.id)
                          return (
                            <div key={p.id}
                              className={`team-player${isAdmin ? ' player-swappable' : ''}${isSel ? ' player-selected' : ''}`}
                              onClick={isAdmin ? () => toggleSwapPlayer(m.number, 2, p.id) : undefined}
                            >
                              <div className="team-player-left">
                                <Avatar p={p} size={28} cls="av-sm-init" />
                                <span className="pname">{p.name}</span>
                              </div>
                              <div className="pbadges">
                                <span className={`chip chip-${p.gender==='male'?'m':'f'}`} style={{ fontSize:'0.72rem',padding:'2px 7px' }}>{p.gender==='male'?'♂':'♀'}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {/* Remaining */}
              {result.remaining.length > 0 && (
                <div className="remain-section">
                  <div className="remain-lbl">⏳ 대기 선수 ({result.remaining.length}명)</div>
                  <div className="remain-list">
                    {result.remaining.map(p => (
                      <div key={p.id} className="remain-chip">
                        <Avatar p={p} size={24} cls="av-remain-init" />
                        <span>{p.name}</span>
                        <span className={`chip chip-${p.skill.toLowerCase()}`} style={{ fontSize:'0.72rem',padding:'2px 7px' }}>{p.skill}조</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* Participation stats */}
              {players.some(p => p.games_played > 0) && (() => {
                const maxG = Math.max(...players.map(p=>p.games_played))
                const minG = Math.min(...players.map(p=>p.games_played))
                return (
                  <div className="remain-section" style={{ marginTop: 24 }}>
                    <div className="remain-lbl">📊 누적 참여 현황 (최소 {minG} · 최대 {maxG}경기)</div>
                    <div style={{ display:'flex',flexWrap:'wrap',gap:6 }}>
                      {[...players].sort((a,b)=>a.games_played-b.games_played).map(p => {
                        const low = p.games_played === minG && minG < maxG
                        const high = p.games_played === maxG && minG < maxG
                        return (
                          <div key={p.id} style={{
                            display:'flex',alignItems:'center',gap:5,padding:'4px 12px',borderRadius:16,fontSize:'0.8rem',
                            background: low?'rgba(81,207,102,0.15)':high?'rgba(255,100,100,0.1)':'rgba(255,255,255,0.04)',
                            border: `1px solid ${low?'rgba(81,207,102,0.4)':high?'rgba(255,100,100,0.3)':'var(--border)'}`
                          }}>
                            <span>{p.name}</span>
                            <span style={{ color:'var(--muted)',fontSize:'0.75rem' }}>{p.games_played}경기</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })()}
              {isAdmin && (
                <div className="action-bar" style={{ marginTop: 20 }}>
                  <button className="btn btn-ghost" onClick={resetHistory}>히스토리 초기화</button>
                  <button className="btn btn-blue" onClick={() => doMatch(true)} style={{ flex: 1 }}>다음 라운드 →</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
