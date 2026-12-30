import type { Player, MatchGame, MatchResult, GameType } from './types'

const SV: Record<string, number> = { A: 1, B: 2, C: 3 }

function bestSplit(sv: number[]): number {
  return Math.min(
    Math.abs((sv[0]+sv[1]) - (sv[2]+sv[3])),
    Math.abs((sv[0]+sv[2]) - (sv[1]+sv[3])),
    Math.abs((sv[0]+sv[3]) - (sv[1]+sv[2]))
  )
}

function groupScore(group: Player[], history: string[][]): number {
  const sv = group.map(p => SV[p.skill])
  const range = Math.max(...sv) - Math.min(...sv)
  const ids = group.map(p => p.id).sort()
  const repeated = history.some(h => h.length === 4 && h.every((id, i) => id === ids[i]))
  const playSum = group.reduce((s, p) => s + (p.games_played || 0), 0)
  return range * range * 8 + bestSplit(sv) + (repeated ? 50 : 0) + playSum * 15
}

function combos<T>(arr: T[], k: number): T[][] {
  if (k === 1) return arr.map(x => [x])
  const res: T[][] = []
  for (let i = 0; i <= arr.length - k; i++) {
    for (const r of combos(arr.slice(i + 1), k - 1)) res.push([arr[i], ...r])
  }
  return res
}

function splitTeams(g: Player[]): [Player[], Player[]] {
  const sv = g.map(p => SV[p.skill])
  const perms: [number[], number[]][] = [[[0,1],[2,3]],[[0,2],[1,3]],[[0,3],[1,2]]]
  let best = perms[0]; let bd = Infinity
  for (const [a, b] of perms) {
    const d = Math.abs(a.reduce((s,i) => s+sv[i], 0) - b.reduce((s,i) => s+sv[i], 0))
    if (d < bd) { bd = d; best = [a, b] }
  }
  return [best[0].map(i => g[i]), best[1].map(i => g[i])]
}

function best4(pool: Player[], h: string[][]): Player[] | null {
  if (pool.length === 4) return [...pool]
  let best: Player[] | null = null; let bs = Infinity
  const n = pool.length
  for (let a = 0; a < n-3; a++)
    for (let b = a+1; b < n-2; b++)
      for (let c = b+1; c < n-1; c++)
        for (let d = c+1; d < n; d++) {
          const g = [pool[a],pool[b],pool[c],pool[d]]; const s = groupScore(g, h)
          if (s < bs) { bs = s; best = g }
        }
  return best
}

function bestMixed(males: Player[], females: Player[], h: string[][]): Player[] | null {
  let best: Player[] | null = null; let bs = Infinity
  for (let a = 0; a < males.length-1; a++)
    for (let b = a+1; b < males.length; b++)
      for (let c = 0; c < females.length-1; c++)
        for (let d = c+1; d < females.length; d++) {
          const g = [males[a],males[b],females[c],females[d]]; const s = groupScore(g, h)
          if (s < bs) { bs = s; best = g }
        }
  if (!best && males.length >= 2 && females.length >= 2)
    best = [males[0], males[1], females[0], females[1]]
  return best
}

function bestNmF(pA: Player[], nA: number, pB: Player[], nB: number, h: string[][]): Player[] | null {
  let best: Player[] | null = null; let bs = Infinity
  for (const ca of combos(pA, nA))
    for (const cb of combos(pB, nB)) {
      const g = [...ca,...cb]; const s = groupScore(g, h)
      if (s < bs) { bs = s; best = g }
    }
  return best
}

export function autoMatch(pool: Player[], history: string[][]): MatchResult {
  const unmatched = [...pool]; const matches: MatchGame[] = []; let num = 1
  while (unmatched.length >= 4) {
    const males   = unmatched.filter(p => p.gender === 'male')
    const females = unmatched.filter(p => p.gender === 'female')
    const possible: GameType[] = []
    if (males.length >= 4)                    possible.push('남자복식')
    if (males.length >= 2 && females.length >= 2) possible.push('혼합복식')
    if (females.length >= 4)                  possible.push('여자복식')
    if (males.length >= 3 && females.length >= 1) possible.push('3남1여')
    if (males.length >= 1 && females.length >= 3) possible.push('1남3여')
    if (!possible.length) break

    const type = possible[Math.floor(Math.random() * possible.length)]
    let sel: Player[] | null = null
    if (type === '남자복식') sel = best4(males, history)
    else if (type === '혼합복식') sel = bestMixed(males, females, history)
    else if (type === '여자복식') sel = best4(females, history)
    else if (type === '3남1여') sel = bestNmF(males, 3, females, 1, history)
    else if (type === '1남3여') sel = bestNmF(females, 3, males, 1, history)
    if (!sel || sel.length !== 4) break

    const [team1, team2] = splitTeams(sel)
    const bal = Math.abs(team1.reduce((s,p) => s+SV[p.skill], 0) - team2.reduce((s,p) => s+SV[p.skill], 0))
    const ids = sel.map(p => p.id).sort()
    const repeated = history.some(h => h.length === 4 && h.every((id, i) => id === ids[i]))
    matches.push({ number: num++, type, team1, team2, bal, repeated })
    sel.forEach(p => { const i = unmatched.findIndex(u => u.id === p.id); if (i !== -1) unmatched.splice(i, 1) })
  }
  return { matches, remaining: unmatched }
}
