export interface Ingredient {
  name: string
  /** Estimated weight as served; set on photo results. */
  grams?: number
  /** 'assumed': not seen directly, e.g. dressing or butter the model added. */
  visibility?: 'visible' | 'assumed'
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
}

export interface FoodResult {
  name: string
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
  /** Total weight of the items, on photo results. */
  grams?: number
  ingredients: Ingredient[]
  source: 'claude' | 'openfoodfacts' | 'spoonacular'
  confidence?: 'high' | 'medium' | 'low'
  notes?: string
}

export interface FoodLog {
  id: string
  user_id: string
  logged_at: string
  date: string
  source: 'photo' | 'text' | 'restaurant' | 'barcode'
  name: string
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
  raw_response?: Record<string, unknown>
  notes?: string
}

export interface DailySummary {
  id: string
  user_id: string
  date: string
  calories_burned: number
  calories_consumed: number
  whoop_strain: number | null
  whoop_recovery: number | null
  updated_at: string
}

export interface WhoopCycleRow {
  user_id: string
  cycle_id: number
  start: string
  end: string | null
  tz_offset: string | null
  day: string
  score_state: 'SCORED' | 'PENDING_SCORE' | 'UNSCORABLE'
  burned: number | null
  strain: number | null
  updated_at?: string
}

export interface WhoopRecoveryRow {
  user_id: string
  cycle_id: number
  sleep_id: string | null
  score_state: WhoopCycleRow['score_state']
  recovery_score: number | null
  resting_heart_rate: number | null
  hrv_rmssd_milli: number | null
  spo2_percentage: number | null
  skin_temp_celsius: number | null
  updated_at?: string
}

export interface WhoopSleepRow {
  user_id: string
  sleep_id: string
  cycle_id: number
  start: string
  end: string
  tz_offset: string | null
  nap: boolean
  score_state: WhoopCycleRow['score_state']
  sleep_performance_percentage: number | null
  sleep_efficiency_percentage: number | null
  sleep_consistency_percentage: number | null
  respiratory_rate: number | null
  in_bed_milli: number | null
  asleep_milli: number | null
  sleep_needed_milli: number | null
  updated_at?: string
}

export interface MacroTotals {
  protein: number
  carbs: number
  fats: number
  fiber: number
}

export interface DeficitState {
  deficit: number
  pct: number
  isDeficit: boolean
  macroTotals: MacroTotals
}

export interface WhoopData {
  burned: number
  strain: number | null
  recovery: number | null
  cycleStart: string | null
  day: string | null
}

export interface RestaurantResult {
  id: number
  name: string
  restaurant: string
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
}

export interface SavedMeal {
  id: string
  user_id: string
  created_at: string
  updated_at: string
  source: FoodLog['source'] | null
  name: string
  calories: number
  protein: number
  carbs: number
  fats: number
  fiber: number
  raw_response?: Record<string, unknown> | null
}
