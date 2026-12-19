export type Access = "rw" | "ro" | "sticky" | "fixed";

export interface FieldDef {
  name: string;
  reg: number;
  msb: number;
  lsb: number;
  access: Access;
  default: number;
  title: string;
  desc: string;
  options: [number, string][];
  block: string;
  double_buffered: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  release_date: string;
  author: string;
  license: string;
  repository: string;
  mirror: string;
}

export interface Meta {
  fields: FieldDef[];
  defaults: number[];
  version: string;
  app: AppInfo;
  gen: { f_min: number; f_max: number; levels: number[] };
}

export interface GenPreset {
  name: string;
  hz: number;
  level_dbm: number;
}

export interface Harmonic {
  n: number;
  f_hz: number;
  vpk_in: number;
  vpk_seen: number;
  gain_db: number;
}

export interface ScopeView {
  f_out: number;
  bw_hz: number;
  in_band: boolean;
  level_dbm: number;
  at_scope_dbm: number;
  vpp_50: number;
  vpp_seen: number;
  rolloff_db: number;
  harmonics: Harmonic[];
  sine_like: boolean;
  t_div_s: number;
  v_div: number;
  sample_rate_min: number;
  notes: string[];
}

export interface Issue {
  level: "error" | "warn" | "info";
  block: string;
  msg: string;
}

export interface Derived {
  f_ref: number;
  f_doubled: number;
  f_r: number;
  f_pfd: number;
  t_pfd_ns: number;
  r: number;
  doubler: boolean;
  div2: boolean;
  int: number;
  frac: number;
  modulus: number;
  phase: number;
  hi_res: boolean;
  n: number;
  integer_mode: boolean;
  sdm_order: number;
  f_vco: number;
  vco_core: number;
  m0: number;
  fb_fundamental: boolean;
  n_loop: number;
  f_div_out: number;
  f_out_a: number;
  f_out_b: number;
  out_a_en: boolean;
  out_b_en: boolean;
  pwr_a_dbm: number;
  pwr_b_dbm: number;
  band_sel_div: number;
  f_band_sel: number;
  channel_step_hz: number;
  phase_deg: number;
  phase_step_deg: number;
  icp_ma: number;
  ld_window_ns: number;
  ld_cycles: number;
  t_sync_s: number;
  frac_spur_step_hz: number;
  ibs_offset_hz: number | null;
  inband_floor_dbc: number;
  issues: Issue[];
}

export interface LoopFilter {
  order: number;
  c1: number;
  c2: number;
  r2: number;
  r3: number;
  c3: number;
}

export interface Settings {
  ref_hz: number;
  ref_source: "tcxo" | "sma";
  rcp_ohm: number;
  kvco_hz_v: number;
  loop_filter: LoopFilter;
  ref_noise: [number, number][];
  ambient_c: number;
  lock_tol_hz: number;
  jitter_f1: number;
  jitter_f2: number;
  residual_hz: number;
  gen_presets: GenPreset[];
  scope_bw_hz: number;
  scope_atten_db: number;
  ref_ppm: number;
}

export interface LinkInfo {
  kind: "sim" | "serial" | "evb_usb" | string;
  name: string;
  detail: string;
  caps: { readback: boolean; ld: boolean; ce: boolean; mute: boolean };
}

export interface EvbUsbDevice {
  selector: { bus: number; address: number; serial: string | null };
  product: string | null;
  manufacturer: string | null;
  device_version: number;
}

export interface SimStatus {
  state: "power_down" | "calibrating" | "settling" | "locked" | "unlocked";
  reason: string | null;
  locked: boolean;
  ld_pin: boolean;
  mux_level: boolean | null;
  vtune: number;
  vco_core: number;
  sub_band: number;
  f_vco_now: number;
  f_out_now: number;
  since_write_us: number;
  band_select_us: number;
  lock_time_us: number | null;
  settle_us: number | null;
  outputs_live: boolean;
  temp_c: number;
  cal_temp_c: number;
  band_sel_done: boolean;
  loss_dig_lock: boolean;
  loss_anlg_lock: boolean;
  spi_error: boolean;
  ce: boolean;
  mute_pin_low: boolean;
}

export interface PowerEstimate {
  domains: [string, number][];
  total_ma: number;
  power_mw: number;
  tj_c: number;
  ambient_c: number;
}

export interface Snapshot {
  regs: number[];
  desired: number[];
  dev_regs: number[] | null;
  dirty: boolean[];
  fields: Record<string, number>;
  derived: Derived;
  settings: Settings;
  link: LinkInfo;
  link_error: string | null;
  auto_apply: boolean;
  pins: { ce: boolean; muted: boolean };
  power: PowerEstimate;
  log_head: number;
  readback: { words: number[]; valid: boolean[]; matches: boolean[]; fields: Record<string, number> } | null;
  pending_db: string[];
  loop: { fc_hz: number; pm_deg: number; stable: boolean };
  sim: SimStatus | null;
}

export interface Status {
  sim: SimStatus | null;
  ld: boolean | null;
  log_head: number;
  link_error: string | null;
}

export interface Txn {
  id: number;
  t_ms: number;
  op: "write" | "read" | "raw" | "note";
  reg: number | null;
  mosi: number | null;
  miso: number | null;
  changes: [string, number, number][];
  note: string;
  ok: boolean;
}

export interface Candidate {
  r: number;
  doubler: boolean;
  div2: boolean;
  f_pfd: number;
  int: number;
  frac: number;
  modulus: number;
  hi_res: boolean;
  m0: number;
  f_vco: number;
  f_out: number;
  error_hz: number;
  integer_mode: boolean;
  inband_dbc: number;
  ibs_offset_hz: number | null;
  frac_spur_step_hz: number;
  score: number;
  notes: string[];
  fields: Record<string, number>;
}

export interface PlanResult {
  m0: number;
  f_vco_target: number;
  candidates: Candidate[];
  error: string | null;
}

export interface LoopAnalysis {
  f: number[];
  ol_mag_db: number[];
  ol_phase_deg: number[];
  cl_mag_db: number[];
  err_mag_db: number[];
  fc_hz: number;
  pm_deg: number;
  f3db_hz: number;
  peaking_db: number;
  zero_hz: number;
  pole1_hz: number;
  pole2_hz: number | null;
  stable: boolean;
}

export interface Transient {
  t_us: number[];
  f_err_hz: number[];
  vtune_dev_mv: number[];
  phase_err_deg: number[];
  settle_s: number | null;
  ld_s: number | null;
  cycle_slips: number;
}

export interface LoopParams {
  icp_a: number;
  kvco_hz_v: number;
  n: number;
  f_pfd: number;
}

export interface Spur {
  offset_hz: number;
  level_dbc: number;
  kind: "pfd" | "ibs" | "frac";
  label: string;
}

export interface NoiseResult {
  f: number[];
  total: number[];
  vco: number[];
  pll: number[];
  reference: number[];
  sdm: number[];
  floor: number[];
  f_out: number;
  f1: number;
  f2: number;
  jitter_fs: number;
  phase_err_deg: number;
  integrated_dbc: number;
  spurs: Spur[];
  marks: [number, number][];
}

export interface Spectrum {
  f: number[];
  dbm: number[];
  center_hz: number;
  span_hz: number;
  rbw_hz: number;
  carrier_dbm: number;
  markers: [number, number, string][];
}

export interface PortInfo {
  path: string;
  kind: string;
  vid: number | null;
  pid: number | null;
  manufacturer: string | null;
  product: string | null;
  serial: string | null;
}

export interface UsbDev {
  vid: number;
  pid: number;
  manufacturer: string | null;
  product: string | null;
  serial: string | null;
  bus: number;
  address: number;
  hint: string | null;
  likely_bridge: boolean;
}

export type ViewId = "gen" | "code" | "adjust" | "arch" | "board" | "planner" | "registers" | "loop" | "noise" | "lab" | "hardware" | "learn" | "about";

// ───────────── «Правка кода» ─────────────

export interface ScriptStep {
  line: number;
  text: string;
  ok: boolean;
  msg: string;
}

export interface ScriptReport {
  ok: boolean;
  dry: boolean;
  link: string;
  errors: ScriptStep[];
  steps: ScriptStep[];
  writes: number;
  elapsed_ms: number;
  f_out_a: number;
}

export interface CodeFile {
  name: string;
  path: string;
  mtime_ms: number | null;
  size: number;
}

export interface CodeProject {
  id: "scripts" | "bridge";
  title: string;
  hint: string;
  dir: string;
  files: CodeFile[];
}

export interface CodeSettings {
  editor: string;
  editor_cmd: string;
  autobuild: boolean;
  port: string;
  scripts_dir: string;
  /** bridge board folder under firmware/bridge: blackpill, bluepill, … */
  board: string;
}

export interface BridgeBoard {
  id: string;
  short: string;
  name: string;
  chip: string;
  dir: string;
  /** contents of the board's wiring.json */
  wiring: unknown;
}

export interface CodeInfo {
  settings: CodeSettings;
  projects: CodeProject[];
  board: string | null;
  boards: BridgeBoard[];
  bridge_root: string;
  editors: { id: string; label: string; found: boolean }[];
  tools: { name: string; path: string | null }[];
  sketch_version: string | null;
  elf: string | null;
  pill_studio: boolean;
}

export interface CodeJob {
  kind: string;
  running: boolean;
  ok: boolean | null;
  lines: string[];
  ident: string | null;
}

// ───────────── «Регулировка» ─────────────

export interface RefPoint {
  date: string;
  expected_hz: number;
  measured_hz: number;
  ppm: number;
}

export interface SurveyPoint {
  hz: number;
  locked: boolean | null;
  vtune: number | null;
  vco_core: number | null;
  lock_us: number | null;
  note: string;
}

export interface LevelPoint {
  hz: number;
  set_dbm: number;
  measured_dbm: number;
}

export interface Passport {
  board: string;
  serial: string;
  notes: string;
  date: string;
  ref_ppm: number;
  ref_points: RefPoint[];
  icp: number | null;
  survey_date: string;
  survey: SurveyPoint[];
  levels: LevelPoint[];
}

export interface IcpRow {
  code: number;
  icp_ma: number;
  fc_hz: number;
  pm_deg: number;
  stable: boolean;
}

export interface AdjustInfo {
  passport: Passport;
  ref_hz: number;
  ref_ppm: number;
  ref_eff: number;
  f_out_a: number;
  icp: number;
  icp_rows: IcpRow[];
  icp_rec: number | null;
  level_offset_db: number | null;
  survey_points: number[];
  readback: boolean;
  sim: boolean;
}
