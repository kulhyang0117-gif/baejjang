export interface Parsed { name: string; gender: 'male' | 'female' }

const IGNORE = new Set([
  '일참','정참','늦참','불참','항목별','멤버별','이름순','투표순','투표','현황','후에','종료'
])

export function parseParticipantText(raw: string): Parsed[] {
  const result: Parsed[] = []
  const seen = new Set<string>()

  let text = raw
    .replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/[\/｜|∣]/g, ' ')
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[^가-힣\d\s\na-zA-Z]/g, ' ')
    .replace(/[ \t]+/g, ' ')

  function add(name: string, g: string) {
    if (!name || IGNORE.has(name) || seen.has(name)) return
    seen.add(name)
    result.push({ name, gender: g === '남' ? 'male' : 'female' })
  }

  // Strategy A: 이름 지역 연도 남/여 (global — 한 줄에 여러 명)
  const rA = /([가-힣]{2,4})\s+[가-힣]{1,4}\s*\d{2}\s*(남|여)/g
  let m: RegExpExecArray | null
  while ((m = rA.exec(text)) !== null) add(m[1], m[2])

  // Strategy B: 줄별, 첫 단어 + 반드시 연도 숫자 선행 후 남/여
  for (const line of text.split('\n')) {
    const tokens = line.trim().split(/\s+/).filter(Boolean)
    if (tokens.length < 3) continue
    const t = tokens[0]
    if (!/^[가-힣]{2,4}$/.test(t) || IGNORE.has(t) || seen.has(t)) continue
    let yearSeen = false
    for (let j = 1; j < tokens.length; j++) {
      if (/^\d{2,4}$/.test(tokens[j])) { yearSeen = true; continue }
      if (yearSeen && (tokens[j] === '남' || tokens[j] === '여')) { add(t, tokens[j]); break }
    }
  }

  // Strategy C: 느슨한 fallback (4명 미만일 때만)
  if (result.length < 4) {
    const rC = /([가-힣]{2,4})\s+(?:[가-힣\d ]{1,24}?)\s*(남|여)(?=[\s\n]|$)/g
    while ((m = rC.exec(text)) !== null) add(m[1], m[2])
  }

  return result
}
