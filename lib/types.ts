export type Gender = 'male' | 'female'
export type Skill = 'A' | 'B' | 'C'
export type GameType = '남자복식' | '혼합복식' | '여자복식' | '3남1여' | '1남3여'

export interface Session {
  id: string
  date: string
  created_at: string
}

export interface Player {
  id: string
  session_id: string
  name: string
  gender: Gender
  skill: Skill
  games_played: number
  arrived: boolean
  photo: string | null
  sort_order: number
}

export interface FormRow {
  tempId: number
  name: string
  gender: Gender
  skill: Skill
  photo: string | null
}

export interface MatchGame {
  number: number
  type: GameType
  team1: Player[]
  team2: Player[]
  bal: number
  repeated: boolean
  dbId?: string
}

export interface MatchResult {
  matches: MatchGame[]
  remaining: Player[]
}
