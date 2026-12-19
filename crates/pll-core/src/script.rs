//! Register scripts (`.pll`): a small text language for the screen «Правка кода».
//!
//! A script changes the configuration, writes it into the chip and checks the
//! result. It is parsed whole before anything runs: a syntax error stops it
//! with the line number and nothing is written.
//!
//! «Проверка» runs it on a throw-away virtual chip with the current configuration
//! ([`crate::Engine::sandbox`]); «Выполнить» runs it on the connected link.

use crate::api::Engine;
use crate::regs::{self, NUM_REGS};
use serde::Serialize;
use std::time::{Duration, Instant};

/// The reference shown in the studio («Справка по языку»).
pub const HELP: &str = "\
# Сценарий регистров 8V97051 (.pll). Одна команда в строке, # — комментарий.
freq 2450 MHz          # план частоты RF_OUTA на текущем пути опоры (Гц/kHz/MHz/GHz, число без единиц — МГц)
level 5                # уровень RF_OUTA, дБм (ближайший из таблицы)
rf on | rf off         # RF_OUTA вкл/выкл
set ICP = 7            # поле регистра по имени из даташита
R4 = 0x00864094        # слово регистра целиком
apply                  # записать изменённые регистры R7→R0
write all              # записать все R7→R0
wait 20 ms             # пауза (ms или s), не больше 10 с
read R6 | read all     # чтение регистров (readback через MUX_OUT = SDO)
expect lock            # захват: симулятор или DIG_LOCK из чтения R6
expect DIG_LOCK = 1    # поле: из последнего чтения, иначе из конфигурации
expect freq 2450 MHz ± 1 kHz
print текст            # строка в отчёт
# Изменения записываются сами перед wait / read / expect и в конце сценария.";

const MAX_WAIT_MS: u64 = 10_000;
const MAX_TOTAL_MS: u64 = 60_000;

#[derive(Clone, Debug, PartialEq)]
enum Cmd {
    Freq(f64),
    Level(f64),
    Rf(bool),
    Set(String, u32),
    Word(usize, u32),
    Apply,
    WriteAll,
    Wait(u64),
    Read(Option<usize>),
    ExpectLock,
    ExpectField(String, u32),
    ExpectFreq(f64, f64),
    Print(String),
}

impl Cmd {
    fn changes_config(&self) -> bool {
        matches!(self, Cmd::Freq(_) | Cmd::Level(_) | Cmd::Rf(_) | Cmd::Set(..) | Cmd::Word(..))
    }
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Step {
    pub line: usize,
    pub text: String,
    pub ok: bool,
    pub msg: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Report {
    /// true — every line parsed and every step passed
    pub ok: bool,
    /// «Проверка» on the virtual chip (true) or a real run
    pub dry: bool,
    pub link: String,
    pub errors: Vec<Step>,
    pub steps: Vec<Step>,
    pub writes: usize,
    pub elapsed_ms: f64,
    pub f_out_a: f64,
}

/// `2450 MHz`, `2.45GHz`, `433.92e6 Hz`, `2450` (МГц).
fn parse_freq(s: &str) -> Option<f64> {
    let t = s.trim().replace(' ', "").to_lowercase();
    let (num, mul) = if let Some(n) = t.strip_suffix("ghz").or_else(|| t.strip_suffix("ггц")) {
        (n, 1e9)
    } else if let Some(n) = t.strip_suffix("mhz").or_else(|| t.strip_suffix("мгц")) {
        (n, 1e6)
    } else if let Some(n) = t.strip_suffix("khz").or_else(|| t.strip_suffix("кгц")) {
        (n, 1e3)
    } else if let Some(n) = t.strip_suffix("hz").or_else(|| t.strip_suffix("гц")) {
        (n, 1.0)
    } else {
        (t.as_str(), 1e6)
    };
    let v: f64 = num.replace(',', ".").parse().ok()?;
    (v.is_finite() && v > 0.0).then_some(v * mul)
}

fn parse_u32(s: &str) -> Option<u32> {
    let t = s.trim().replace('_', "");
    if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        u32::from_str_radix(h, 16).ok()
    } else if let Some(b) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        u32::from_str_radix(b, 2).ok()
    } else {
        t.parse().ok()
    }
}

fn parse_reg(s: &str) -> Option<usize> {
    let t = s.trim();
    let n = t.strip_prefix('R').or_else(|| t.strip_prefix('r'))?;
    n.parse::<usize>().ok().filter(|&r| r < NUM_REGS)
}

fn parse_ms(s: &str) -> Option<u64> {
    let t = s.trim().replace(' ', "").to_lowercase();
    let (n, mul) = if let Some(n) = t.strip_suffix("ms").or_else(|| t.strip_suffix("мс")) {
        (n.to_string(), 1.0)
    } else if let Some(n) = t.strip_suffix('s').or_else(|| t.strip_suffix('с')) {
        (n.to_string(), 1000.0)
    } else {
        (t, 1.0)
    };
    let v: f64 = n.replace(',', ".").parse().ok()?;
    (v.is_finite() && v >= 0.0).then(|| (v * mul).round() as u64)
}

fn field_eq(rest: &str) -> Result<(String, u32), String> {
    let (name, val) = rest.split_once('=').ok_or("ожидается ПОЛЕ = значение")?;
    let name = name.trim().to_uppercase();
    let f = regs::field(&name).ok_or_else(|| format!("нет поля {name} (имена — как в даташите)"))?;
    let v = parse_u32(val).ok_or_else(|| format!("{name}: значение «{}» не число", val.trim()))?;
    if v > f.max() {
        return Err(format!("{name}: {v} больше максимума {}", f.max()));
    }
    Ok((name, v))
}

fn parse_line(line: &str) -> Result<Option<Cmd>, String> {
    let code = line.split('#').next().unwrap_or("").trim();
    if code.is_empty() {
        return Ok(None);
    }
    let (head, rest) = code.split_once(char::is_whitespace).map(|(h, r)| (h, r.trim())).unwrap_or((code, ""));
    let kw = head.to_lowercase();
    let cmd = match kw.as_str() {
        "freq" | "частота" => Cmd::Freq(parse_freq(rest).ok_or("freq: ожидается частота, например 2450 MHz")?),
        "level" | "уровень" => {
            let t = rest.to_lowercase().replace("dbm", "").replace("дбм", "");
            Cmd::Level(t.trim().replace(',', ".").parse().map_err(|_| "level: ожидается уровень в дБм")?)
        }
        "rf" => match rest.to_lowercase().as_str() {
            "on" | "1" | "вкл" => Cmd::Rf(true),
            "off" | "0" | "выкл" => Cmd::Rf(false),
            _ => return Err("rf: ожидается on или off".into()),
        },
        "set" => {
            let (n, v) = field_eq(rest)?;
            Cmd::Set(n, v)
        }
        "apply" => Cmd::Apply,
        "write" if rest.eq_ignore_ascii_case("all") => Cmd::WriteAll,
        "wait" | "пауза" => {
            let ms = parse_ms(rest).ok_or("wait: ожидается время, например 20 ms")?;
            if ms > MAX_WAIT_MS {
                return Err(format!("wait: не больше {} с", MAX_WAIT_MS / 1000));
            }
            Cmd::Wait(ms)
        }
        "read" => {
            if rest.eq_ignore_ascii_case("all") {
                Cmd::Read(None)
            } else {
                Cmd::Read(Some(parse_reg(rest).ok_or("read: ожидается R0…R7 или all")?))
            }
        }
        "expect" => {
            let low = rest.to_lowercase();
            if low == "lock" {
                Cmd::ExpectLock
            } else if let Some(f) = low.strip_prefix("freq") {
                let (fv, tol) = match f.split_once('±').or_else(|| f.split_once("+-")) {
                    Some((a, b)) => (a, parse_freq(b).map(|t| if b.trim().chars().all(|c| c.is_ascii_digit() || c == '.') { t / 1e6 } else { t })),
                    None => (f, Some(1.0)),
                };
                let fv = parse_freq(fv).ok_or("expect freq: ожидается частота")?;
                Cmd::ExpectFreq(fv, tol.ok_or("expect freq: допуск, например ± 1 kHz")?)
            } else {
                let (n, v) = field_eq(rest)?;
                Cmd::ExpectField(n, v)
            }
        }
        "print" => Cmd::Print(rest.to_string()),
        _ => {
            if let Some(r) = parse_reg(head.trim_end_matches('=')) {
                let val = code.split_once('=').map(|(_, v)| v).ok_or("ожидается Rn = 0x........")?;
                let w = parse_u32(val).ok_or("слово регистра: ожидается 0x........")?;
                if (w & 7) as usize != r {
                    return Err(format!("младшие биты 0x{w:08X} адресуют R{}, а не R{r}", w & 7));
                }
                Cmd::Word(r, w)
            } else {
                return Err(format!("неизвестная команда «{head}» — см. справку"));
            }
        }
    };
    Ok(Some(cmd))
}

/// Parse a whole script: commands with their line numbers, or every error.
fn parse(text: &str) -> (Vec<(usize, String, Cmd)>, Vec<Step>) {
    let mut cmds = vec![];
    let mut errs = vec![];
    for (i, line) in text.lines().enumerate() {
        match parse_line(line) {
            Ok(Some(c)) => cmds.push((i + 1, line.trim().to_string(), c)),
            Ok(None) => {}
            Err(msg) => errs.push(Step { line: i + 1, text: line.trim().to_string(), ok: false, msg }),
        }
    }
    (cmds, errs)
}

/// Syntax check only (no engine): the errors with their lines.
pub fn lint(text: &str) -> Vec<Step> {
    parse(text).1
}

pub(crate) fn locked(e: &mut Engine) -> Result<Option<bool>, String> {
    if let Some(s) = e.sim_status() {
        return Ok(Some(s.locked));
    }
    if e.link.info().caps.readback {
        e.read_register(6).map_err(|x| x.to_string())?;
        return Ok(e.readback.map(|(w, _, _)| regs::get(&w, "DIG_LOCK") == 1));
    }
    match e.link.read_ld() {
        Ok(v) => Ok(v),
        Err(x) => Err(x.to_string()),
    }
}

fn exec(e: &mut Engine, cmd: &Cmd, writes: &mut usize, waited: &mut u64) -> Result<String, String> {
    let err = |x: crate::Error| x.to_string();
    match cmd {
        Cmd::Freq(hz) => {
            let c = e.tune_regs(*hz, None).map_err(err)?;
            let d = e.derived();
            let fr = |k: &str| c.fields.get(k).copied().unwrap_or(0);
            Ok(format!("RF_OUTA = {:.6} МГц (INT {}, FRAC {}, MOD {})", d.f_out_a / 1e6, fr("INT"), fr("FRAC"), fr("MOD")))
        }
        Cmd::Level(dbm) => {
            let (l, code, hi) = crate::generator::level_code(*dbm);
            regs::set(&mut e.regs, "RF_OUTA_PWR", code);
            regs::set(&mut e.regs, "RF_OUTA_HI_PWR", hi as u32);
            Ok(format!("уровень {l:+.0} дБм (PWR {code}, HI_PWR {})", hi as u8))
        }
        Cmd::Rf(on) => {
            regs::set(&mut e.regs, "RF_OUTA_EN", *on as u32);
            if *on {
                regs::set(&mut e.regs, "POWER_DOWN", 0);
                regs::set(&mut e.regs, "VCO_POWER_DOWN", 0);
            }
            Ok(if *on { "RF_OUTA включён" } else { "RF_OUTA выключен" }.into())
        }
        Cmd::Set(n, v) => {
            if !regs::set(&mut e.regs, n, *v) {
                return Err(format!("{n} не принимает {v}"));
            }
            Ok(format!("{n} = {v}"))
        }
        Cmd::Word(r, w) => {
            e.regs[*r] = regs::sanitize(*r, *w);
            Ok(format!("R{r} = 0x{:08X}", e.regs[*r]))
        }
        Cmd::Apply => {
            let w = e.apply().map_err(err)?;
            *writes += w.len();
            Ok(if w.is_empty() { "нет изменений".into() } else { format!("записано: {}", names(&w)) })
        }
        Cmd::WriteAll => {
            let w = e.write_all().map_err(err)?;
            *writes += w.len();
            Ok(format!("записано: {}", names(&w)))
        }
        Cmd::Wait(ms) => {
            if *waited + ms > MAX_TOTAL_MS {
                return Err(format!("паузы сценария больше {} с", MAX_TOTAL_MS / 1000));
            }
            *waited += ms;
            std::thread::sleep(Duration::from_millis(*ms));
            Ok(format!("{ms} мс"))
        }
        Cmd::Read(r) => {
            let list: Vec<usize> = r.map(|r| vec![r]).unwrap_or_else(|| (0..NUM_REGS).collect());
            let mut out = vec![];
            for r in list {
                let w = e.read_register(r).map_err(err)?;
                let ok = e.readback.map(|(_, _, m)| m[r]).unwrap_or(false);
                out.push(format!("R{r}=0x{w:08X}{}", if ok { " ✓" } else { " ≠" }));
            }
            Ok(out.join("  "))
        }
        Cmd::ExpectLock => match locked(e)? {
            Some(true) => Ok("захват есть".into()),
            Some(false) => Err("нет захвата".into()),
            None => Err("захват не узнать: транспорт не читает LD и регистры".into()),
        },
        Cmd::ExpectField(n, v) => {
            let f = regs::field(n).ok_or("нет поля")?;
            let (got, src) = match e.readback {
                Some((w, valid, _)) if valid[f.reg] => (f.get(&w), "чтение"),
                _ => (regs::get(&e.regs, n), "конфигурация"),
            };
            if got == *v {
                Ok(format!("{n} = {got} ({src})"))
            } else {
                Err(format!("{n} = {got}, ожидалось {v} ({src})"))
            }
        }
        Cmd::ExpectFreq(hz, tol) => {
            let f = e.derived().f_out_a;
            if (f - hz).abs() <= *tol {
                Ok(format!("RF_OUTA = {:.6} МГц", f / 1e6))
            } else {
                Err(format!("RF_OUTA = {:.6} МГц, ожидалось {:.6} ± {:.3} кГц", f / 1e6, hz / 1e6, tol / 1e3))
            }
        }
        Cmd::Print(t) => Ok(t.clone()),
    }
}

fn names(w: &[usize]) -> String {
    w.iter().map(|r| format!("R{r}")).collect::<Vec<_>>().join(" ")
}

/// Run a script on `e`. `dry` only marks the report (the caller passes a sandbox).
pub fn run(e: &mut Engine, text: &str, dry: bool) -> Report {
    let t0 = Instant::now();
    let (cmds, errors) = parse(text);
    let mut rep = Report { dry, link: e.link.info().name, errors, ..Default::default() };
    if !rep.errors.is_empty() {
        rep.f_out_a = e.derived().f_out_a;
        return rep;
    }
    e.note(format!("Сценарий: {} команд{}", cmds.len(), if dry { " (проверка на симуляторе)" } else { "" }));
    let (mut writes, mut waited, mut pending, mut ok) = (0usize, 0u64, false, true);
    for (line, text, cmd) in &cmds {
        // flush the configuration before anything that looks at the chip
        if pending && !cmd.changes_config() && !matches!(cmd, Cmd::Apply | Cmd::WriteAll | Cmd::Print(_)) {
            match e.apply() {
                Ok(w) => writes += w.len(),
                Err(x) => {
                    rep.steps.push(Step { line: *line, text: text.clone(), ok: false, msg: format!("запись: {x}") });
                    ok = false;
                    break;
                }
            }
            pending = false;
        }
        let res = exec(e, cmd, &mut writes, &mut waited);
        if cmd.changes_config() {
            pending = true;
        } else if matches!(cmd, Cmd::Apply | Cmd::WriteAll) {
            pending = false;
        }
        let step_ok = res.is_ok();
        rep.steps.push(Step { line: *line, text: text.clone(), ok: step_ok, msg: res.unwrap_or_else(|m| m) });
        if !step_ok {
            ok = false;
            break;
        }
    }
    if ok && pending {
        match e.apply() {
            Ok(w) => {
                writes += w.len();
                if !w.is_empty() {
                    rep.steps.push(Step { line: 0, text: "(конец)".into(), ok: true, msg: format!("записано: {}", names(&w)) });
                }
            }
            Err(x) => {
                ok = false;
                rep.steps.push(Step { line: 0, text: "(конец)".into(), ok: false, msg: format!("запись: {x}") });
            }
        }
    }
    rep.ok = ok;
    rep.writes = writes;
    rep.elapsed_ms = t0.elapsed().as_secs_f64() * 1e3;
    rep.f_out_a = e.derived().f_out_a;
    e.note(format!("Сценарий {}: шагов {}, записано регистров {}", if ok { "выполнен" } else { "остановлен" }, rep.steps.len(), writes));
    rep
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_examples_pass_on_the_virtual_chip() {
        for (name, text) in [
            ("01", include_str!("../../../scripts/01_start_2450.pll")),
            ("02", include_str!("../../../scripts/02_readback.pll")),
            ("03", include_str!("../../../scripts/03_hop.pll")),
        ] {
            let e = Engine::new(None);
            let rep = run(&mut e.sandbox(), text, true);
            assert!(rep.ok, "{name}: {:#?}", rep);
        }
    }

    #[test]
    fn units_and_numbers() {
        assert_eq!(parse_freq("2450 MHz"), Some(2450e6));
        assert_eq!(parse_freq("2.45GHz"), Some(2.45e9));
        assert_eq!(parse_freq("433,92"), Some(433.92e6));
        assert_eq!(parse_freq("1 kHz"), Some(1e3));
        assert_eq!(parse_u32("0x1F"), Some(31));
        assert_eq!(parse_u32("0b101"), Some(5));
        assert_eq!(parse_ms("1.5 s"), Some(1500));
        assert_eq!(parse_ms("20ms"), Some(20));
        assert_eq!(parse_reg("R7"), Some(7));
        assert_eq!(parse_reg("R8"), None);
    }

    #[test]
    fn errors_carry_line_numbers_and_nothing_runs() {
        let errs = lint("freq 2450 MHz\nset NOPE = 1\nfoo\nR4 = 0x00000005\nwait 99 s\n");
        let lines: Vec<usize> = errs.iter().map(|s| s.line).collect();
        assert_eq!(lines, vec![2, 3, 4, 5]);
        let mut e = Engine::new(None);
        let before = e.regs;
        let rep = run(&mut e, "freq 1000 MHz\nbogus", false);
        assert!(!rep.ok && rep.steps.is_empty());
        assert_eq!(e.regs, before);
    }

    #[test]
    fn script_tunes_writes_and_checks_on_the_sim() {
        let mut e = Engine::new(None);
        let text = "# пример\nfreq 2450 MHz\nlevel 5\nrf on\nset ICP = 7\nwait 30 ms\nexpect lock\nread R7\nexpect DEV_ID = 6\nexpect freq 2450 MHz ± 1 kHz\n";
        let mut sb = e.sandbox();
        let rep = run(&mut sb, text, true);
        assert!(rep.ok, "{:#?}", rep);
        assert!((rep.f_out_a - 2450e6).abs() < 1.0);
        // the sandbox did not touch the real engine
        assert!((e.derived().f_out_a - 2450e6).abs() > 1.0);
        let rep = run(&mut e, text, false);
        assert!(rep.ok, "{:#?}", rep);
        assert!(rep.writes > 0);
        let bad = run(&mut e, "expect ICP = 3", false);
        assert!(!bad.ok && bad.steps[0].msg.contains("ожидалось 3"));
    }
}
