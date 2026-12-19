//! «Регулировка»: tuning one particular EVB against instruments and keeping the
//! result as the board's passport.
//!
//! 1. Reference: a frequency counter on RF_OUTA gives the real reference error
//!    in ppm; every later frequency is computed from the corrected reference.
//! 2. Charge pump: ICP codes against the loop filter on the board (crossover
//!    frequency and phase margin), the code with the best margin recommended.
//! 3. Lock across the range: tune several points, check lock (simulator, or
//!    DIG_LOCK read back over USB), restore the configuration.
//! 4. Output level: measured power against the level table, mean correction.
//!
//! The passport is persisted with the settings and can be exported / imported as JSON.

use crate::api::Engine;
use crate::loopfilter;
use crate::regs;
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct RefPoint {
    pub date: String,
    /// RF_OUTA the studio expected (computed from the previous reference)
    pub expected_hz: f64,
    pub measured_hz: f64,
    /// reference error found by this point, ppm
    pub ppm: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct SurveyPoint {
    pub hz: f64,
    pub locked: Option<bool>,
    pub vtune: Option<f64>,
    pub vco_core: Option<u8>,
    pub lock_us: Option<f64>,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct LevelPoint {
    pub hz: f64,
    pub set_dbm: f64,
    pub measured_dbm: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Passport {
    pub board: String,
    pub serial: String,
    pub notes: String,
    /// date of the last change (from the UI, local)
    pub date: String,
    pub ref_ppm: f64,
    pub ref_points: Vec<RefPoint>,
    pub icp: Option<u32>,
    pub survey_date: String,
    pub survey: Vec<SurveyPoint>,
    pub levels: Vec<LevelPoint>,
}

impl Passport {
    pub fn level_offset_db(&self) -> Option<f64> {
        (!self.levels.is_empty())
            .then(|| self.levels.iter().map(|l| l.measured_dbm - l.set_dbm).sum::<f64>() / self.levels.len() as f64)
    }
}

/// New reference error from one counter reading of RF_OUTA.
/// `ref_nom` nominal reference, `ref_eff` the one used now, `expected` RF_OUTA computed from `ref_eff`.
pub fn ppm_from_measurement(ref_nom: f64, ref_eff: f64, expected: f64, measured: f64) -> Result<f64> {
    if !(expected > 0.0 && measured > 0.0 && ref_nom > 0.0) {
        return Err(Error::Invalid("нужны ожидаемая и измеренная частоты больше нуля".into()));
    }
    let ratio = measured / expected;
    if (ratio - 1.0).abs() > 200e-6 {
        return Err(Error::Invalid(format!(
            "расхождение {:.1} ppm — это не погрешность опоры: проверьте, та ли частота на выходе и единицы измерения",
            (ratio - 1.0) * 1e6
        )));
    }
    // 0.0001 ppm is far below any counter; rounding keeps the UI free of float noise.
    Ok((((ref_eff * ratio / ref_nom - 1.0) * 1e6) * 1e4).round() / 1e4)
}

#[derive(Serialize, Clone, Debug)]
pub struct IcpRow {
    pub code: u32,
    pub icp_ma: f64,
    pub fc_hz: f64,
    pub pm_deg: f64,
    pub stable: bool,
}

fn icp_table(e: &Engine) -> (Vec<IcpRow>, Option<u32>) {
    let d = e.derived();
    let base = e.loop_params(&d);
    let mut rows = vec![];
    for code in 0..=regs::field("ICP").map(|f| f.max()).unwrap_or(15) {
        let mut lp = base.clone();
        lp.icp_a = regs::icp_amps(code, e.settings.rcp_ohm);
        let a = loopfilter::analyze(&e.settings.loop_filter, &lp);
        rows.push(IcpRow { code, icp_ma: lp.icp_a * 1e3, fc_hz: a.fc_hz, pm_deg: a.pm_deg, stable: a.stable });
    }
    // best phase margin; among near-equal margins the wider loop (faster lock)
    let best_pm = rows.iter().filter(|r| r.stable).map(|r| r.pm_deg).fold(f64::NAN, f64::max);
    let rec = rows
        .iter()
        .filter(|r| r.stable && r.pm_deg >= best_pm - 2.0)
        .max_by(|a, b| a.fc_hz.total_cmp(&b.fc_hz))
        .map(|r| r.code);
    (rows, rec)
}

fn survey_points() -> Vec<f64> {
    let (lo, hi) = crate::generator::range();
    [250e6, 1000e6, 2200e6, 2750e6, 3300e6, 3850e6, 4400e6, 5500e6]
        .into_iter()
        .filter(|f| (lo..=hi).contains(f))
        .collect()
}

fn survey(e: &mut Engine, points: &[f64]) -> Result<Vec<SurveyPoint>> {
    let saved = e.regs;
    let mut out = vec![];
    for &hz in points {
        let mut p = SurveyPoint { hz, ..Default::default() };
        match e.tune_regs(hz, None).and_then(|_| e.apply()) {
            Ok(_) => {
                if e.sim_status().is_some() {
                    let t0 = Instant::now();
                    loop {
                        let s = e.sim_status().expect("sim");
                        if s.locked || s.state == "failed" || t0.elapsed() > Duration::from_millis(200) {
                            p.locked = Some(s.locked);
                            p.vtune = Some(s.vtune);
                            p.vco_core = Some(s.vco_core);
                            p.lock_us = s.lock_time_us;
                            p.note = s.reason.clone().unwrap_or_default();
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(2));
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(20));
                    match crate::script::locked(e) {
                        Ok(v) => p.locked = v,
                        Err(x) => p.note = x,
                    }
                    if p.locked.is_none() && p.note.is_empty() {
                        p.note = "захват не узнать этим транспортом".into();
                    }
                }
            }
            Err(x) => p.note = x.to_string(),
        }
        out.push(p);
    }
    e.regs = saved;
    e.apply()?;
    Ok(out)
}

fn retune_to(e: &mut Engine, target: f64) -> Result<()> {
    e.push_env();
    if target > 0.0 {
        // the output was set to a round frequency; the reference change only moved it by ppm
        let round = (target / 1e3).round() * 1e3;
        let saved = e.regs;
        if e.tune_regs(round, None).is_err() && e.tune_regs(target, None).is_err() {
            e.regs = saved;
            e.note(format!("Регулировка: {:.6} МГц не перестроить точно — настройте частоту заново", target / 1e6));
        }
    }
    e.persist();
    e.apply()?;
    Ok(())
}

fn summary(e: &mut Engine) -> Value {
    let d = e.derived();
    let (icp_rows, icp_rec) = icp_table(e);
    json!({
        "passport": e.passport,
        "ref_hz": e.settings.ref_hz,
        "ref_ppm": e.settings.ref_ppm,
        "ref_eff": e.ref_eff(),
        "f_out_a": d.f_out_a,
        "icp": regs::get(&e.regs, "ICP"),
        "icp_rows": icp_rows,
        "icp_rec": icp_rec,
        "level_offset_db": e.passport.level_offset_db(),
        "survey_points": survey_points(),
        "readback": e.link.info().caps.readback,
        "sim": e.sim_status().is_some(),
    })
}

fn date(a: &Value) -> String {
    a.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string()
}

fn num(a: &Value, k: &str) -> Result<f64> {
    a.get(k).and_then(|v| v.as_f64()).ok_or_else(|| Error::Invalid(format!("параметр '{k}': нужно число")))
}

pub fn handle(e: &mut Engine, cmd: &str, a: &Value) -> Result<Value> {
    match cmd {
        "adjust_get" => {}
        "adjust_ref_preview" => {
            let expected = e.derived().f_out_a;
            let ppm = ppm_from_measurement(e.settings.ref_hz, e.ref_eff(), expected, num(a, "measured_hz")?)?;
            return Ok(json!({ "ppm": ppm, "delta_ppm": ppm - e.settings.ref_ppm, "expected_hz": expected }));
        }
        "adjust_ref_apply" => {
            let expected = e.derived().f_out_a;
            let measured = num(a, "measured_hz")?;
            let ppm = ppm_from_measurement(e.settings.ref_hz, e.ref_eff(), expected, measured)?;
            e.settings.ref_ppm = ppm;
            e.passport.ref_ppm = ppm;
            e.passport.ref_points.push(RefPoint { date: date(a), expected_hz: expected, measured_hz: measured, ppm });
            e.passport.date = date(a);
            retune_to(e, expected)?;
            e.note(format!("Регулировка: опора {:+.3} ppm, RF_OUTA перестроен на {:.6} МГц", ppm, expected / 1e6));
        }
        "adjust_ref_set" => {
            let ppm = num(a, "ppm")?;
            if ppm.abs() > 200.0 {
                return Err(Error::Invalid("поправка опоры больше ±200 ppm".into()));
            }
            let target = e.derived().f_out_a;
            e.settings.ref_ppm = ppm;
            e.passport.ref_ppm = ppm;
            e.passport.date = date(a);
            retune_to(e, target)?;
            e.note(format!("Регулировка: поправка опоры {:+.3} ppm", ppm));
        }
        "adjust_icp_apply" => {
            let code = num(a, "code")? as u32;
            if !regs::set(&mut e.regs, "ICP", code) {
                return Err(Error::Invalid(format!("ICP не принимает {code}")));
            }
            e.passport.icp = Some(code);
            e.passport.date = date(a);
            e.persist();
            e.apply()?;
            e.note(format!("Регулировка: ICP = {code}"));
        }
        "adjust_survey" => {
            let pts: Vec<f64> = a
                .get("points_hz")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .filter(|v: &Vec<f64>| !v.is_empty())
                .unwrap_or_else(survey_points);
            if pts.len() > 32 {
                return Err(Error::Invalid("не больше 32 точек".into()));
            }
            let res = survey(e, &pts)?;
            let ok = res.iter().filter(|p| p.locked == Some(true)).count();
            e.note(format!("Регулировка: захват по диапазону {ok} из {}", res.len()));
            e.passport.survey = res;
            e.passport.survey_date = date(a);
            e.passport.date = date(a);
            e.persist();
        }
        "adjust_level_add" => {
            let p = LevelPoint { hz: num(a, "hz")?, set_dbm: num(a, "set_dbm")?, measured_dbm: num(a, "measured_dbm")? };
            if (p.measured_dbm - p.set_dbm).abs() > 30.0 {
                return Err(Error::Invalid("разница больше 30 дБ — проверьте аттенюатор и единицы".into()));
            }
            e.passport.levels.push(p);
            e.passport.date = date(a);
            e.persist();
        }
        "adjust_level_clear" => {
            e.passport.levels.clear();
            e.persist();
        }
        "adjust_set_info" => {
            for (k, slot) in [("board", &mut e.passport.board), ("serial", &mut e.passport.serial), ("notes", &mut e.passport.notes)] {
                if let Some(v) = a.get(k).and_then(|v| v.as_str()) {
                    *slot = v.to_string();
                }
            }
            e.persist();
        }
        "adjust_export" => {
            let mut p = e.passport.clone();
            p.ref_ppm = e.settings.ref_ppm;
            p.icp = Some(regs::get(&e.regs, "ICP"));
            return Ok(json!({ "text": serde_json::to_string_pretty(&json!({ "pll_studio_passport": 1, "passport": p }))? }));
        }
        "adjust_import" => {
            let text = a.get("text").and_then(|v| v.as_str()).ok_or_else(|| Error::Invalid("нет текста паспорта".into()))?;
            let v: Value = serde_json::from_str(text).map_err(|x| Error::Invalid(format!("паспорт не JSON: {x}")))?;
            let p: Passport = serde_json::from_value(v.get("passport").cloned().unwrap_or(v))?;
            if p.ref_ppm.abs() > 200.0 {
                return Err(Error::Invalid("в паспорте поправка опоры больше ±200 ppm".into()));
            }
            let target = e.derived().f_out_a;
            e.settings.ref_ppm = p.ref_ppm;
            if let Some(c) = p.icp {
                regs::set(&mut e.regs, "ICP", c);
            }
            e.passport = p;
            retune_to(e, target)?;
            e.note(format!("Паспорт платы загружен: опора {:+.3} ppm", e.settings.ref_ppm));
        }
        "adjust_reset" => {
            let target = e.derived().f_out_a;
            e.passport = Passport::default();
            e.settings.ref_ppm = 0.0;
            retune_to(e, target)?;
            e.note("Регулировка сброшена: поправка опоры 0 ppm, паспорт пуст");
        }
        other => return Err(Error::UnknownCommand(other.to_string())),
    }
    Ok(summary(e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ppm_from_counter() {
        // reference 10 ppm high → output 10 ppm high
        let p = ppm_from_measurement(25e6, 25e6, 2450e6, 2450e6 * (1.0 + 10e-6)).unwrap();
        assert!((p - 10.0).abs() < 1e-6);
        // already corrected by 10 ppm, a second reading 1 ppm low gives ≈ 9 ppm
        let eff = 25e6 * (1.0 + 10e-6);
        let p = ppm_from_measurement(25e6, eff, 2450e6, 2450e6 * (1.0 - 1e-6)).unwrap();
        assert!((p - 9.0).abs() < 1e-3, "{p}");
        assert!(ppm_from_measurement(25e6, 25e6, 2450e6, 2451e6).is_err());
    }

    #[test]
    fn reference_correction_keeps_output_frequency() {
        let mut e = Engine::new(None);
        e.handle("tune", json!({"hz": 2450e6})).unwrap();
        e.handle("adjust_ref_apply", json!({"measured_hz": 2450e6 * (1.0 + 5e-6), "date": "2026-12-19"})).unwrap();
        assert!((e.settings.ref_ppm - 5.0).abs() < 1e-6);
        assert!((e.ref_eff() - 25e6 * (1.0 + 5e-6)).abs() < 1e-3);
        assert!((e.derived().f_out_a - 2450e6).abs() < 50.0, "{}", e.derived().f_out_a);
        assert_eq!(e.passport.ref_points.len(), 1);
    }

    #[test]
    fn icp_survey_level_and_passport_round_trip() {
        let mut e = Engine::new(None);
        let s = e.handle("adjust_get", json!({})).unwrap();
        assert_eq!(s["data"]["icp_rows"].as_array().unwrap().len(), 16);
        let rec = s["data"]["icp_rec"].as_u64().unwrap();
        e.handle("adjust_icp_apply", json!({"code": rec})).unwrap();
        assert_eq!(regs::get(&e.regs, "ICP") as u64, rec);

        let before = e.regs;
        e.handle("adjust_survey", json!({"points_hz": [2200e6, 3300e6]})).unwrap();
        assert_eq!(e.passport.survey.len(), 2);
        assert!(e.passport.survey.iter().all(|p| p.locked == Some(true)), "{:?}", e.passport.survey);
        assert_eq!(e.regs, before, "survey restores the configuration");

        e.handle("adjust_level_add", json!({"hz": 2450e6, "set_dbm": 5.0, "measured_dbm": 3.5})).unwrap();
        assert_eq!(e.passport.level_offset_db(), Some(-1.5));
        e.handle("adjust_set_info", json!({"serial": "EVB-01"})).unwrap();
        e.handle("adjust_ref_set", json!({"ppm": -2.5})).unwrap();

        let text = e.handle("adjust_export", json!({})).unwrap()["data"]["text"].as_str().unwrap().to_string();
        let mut f = Engine::new(None);
        f.handle("adjust_import", json!({"text": text})).unwrap();
        assert_eq!(f.passport.serial, "EVB-01");
        assert!((f.settings.ref_ppm + 2.5).abs() < 1e-9);
        assert_eq!(regs::get(&f.regs, "ICP") as u64, rec);
        f.handle("adjust_reset", json!({})).unwrap();
        assert_eq!(f.settings.ref_ppm, 0.0);
    }
}
