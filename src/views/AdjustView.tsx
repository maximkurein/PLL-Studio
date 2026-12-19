import { useCallback, useEffect, useState } from "react";
import { Activity, Download, Gauge, RotateCcw, SlidersHorizontal, Upload, Waves, Crosshair } from "lucide-react";
import { useStore } from "../lib/store";
import { codeCall, isTauri, localStamp, openTextFile, saveTextFile } from "../lib/api";
import { fmtF, parseFreq } from "../lib/format";
import type { AdjustInfo } from "../lib/types";
import { Badge, Button, Card, Hint, NumField, PageHeader, Row, cx } from "../components/ui";
import { BridgeWiring } from "../components/BridgeWiring";

const inp = "h-8 rounded-lg bg-panel2 border border-line px-2 text-[12.5px] outline-none focus:border-accent num";

export function AdjustView() {
  const call = useStore((s) => s.call);
  const toast = useStore((s) => s.toast);
  const snap = useStore((s) => s.snap)!;
  const [a, setA] = useState<AdjustInfo | null>(null);
  const [meas, setMeas] = useState("");
  const [preview, setPreview] = useState<{ ppm: number; delta_ppm: number; expected_hz: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [wiring, setWiring] = useState(false);
  const [lvl, setLvl] = useState({ meas: "" });
  const [info, setInfo] = useState({ board: "", serial: "", notes: "" });

  const adj = useCallback(
    async (cmd: string, args: Record<string, unknown> = {}) => {
      const r = await call<{ data: AdjustInfo }>(`adjust_${cmd}`, { date: localStamp(), ...args });
      if (r?.data && "passport" in r.data) {
        setA(r.data);
        return r.data;
      }
      return (r?.data as unknown) ?? null;
    },
    [call]
  );

  useEffect(() => {
    void (async () => {
      const d = (await adj("get")) as AdjustInfo | null;
      if (d) setInfo({ board: d.passport.board, serial: d.passport.serial, notes: d.passport.notes });
    })();
  }, [adj]);

  // ICP table follows the loop filter / frequency changed elsewhere
  useEffect(() => {
    void adj("get");
  }, [adj, snap.settings.loop_filter, snap.fields.ICP, snap.derived.f_out_a]);

  if (!a) return null;
  const p = a.passport;
  const d = snap.derived;
  const measHz = parseFreq(meas);

  const doPreview = async () => {
    if (!measHz) return toast("err", "Введите измеренную частоту, например 2450.0123 МГц");
    const r = (await call<{ data: { ppm: number; delta_ppm: number; expected_hz: number } }>("adjust_ref_preview", { measured_hz: measHz }))?.data;
    if (r) setPreview(r);
  };

  const exportPassport = async () => {
    const r = (await call<{ data: { text: string } }>("adjust_export"))?.data;
    if (!r) return;
    const name = `passport_${(p.serial || "evb").replace(/[^\wА-Яа-я.-]+/g, "_")}.json`;
    const path = await saveTextFile(name, r.text, { name: "Паспорт платы", extensions: ["json"] });
    if (path) toast("ok", `Паспорт сохранён: ${path}`);
  };

  const importPassport = async () => {
    const text = await openTextFile();
    if (!text) return;
    const d2 = (await adj("import", { text })) as AdjustInfo | null;
    if (d2) {
      setInfo({ board: d2.passport.board, serial: d2.passport.serial, notes: d2.passport.notes });
      toast("ok", `Паспорт загружен: опора ${d2.ref_ppm >= 0 ? "+" : ""}${d2.ref_ppm.toFixed(3)} ppm, ICP ${d2.icp}`);
    }
  };

  const saveInfo = () => void adj("set_info", info);
  const linkName = snap.link.kind === "sim" ? "симулятор" : snap.link.name;

  return (
    <div className="max-w-[1400px] space-y-4">
      <PageHeader
        title="Регулировка"
        icon={<SlidersHorizontal size={21} />}
        subtitle="Настройка конкретной платы по приборам: поправка опорного генератора по частотомеру, ток накачки под фильтр петли, захват по диапазону и уровень выхода. Итог хранится паспортом платы."
        actions={
          <>
            <Button size="sm" variant={wiring ? "primary" : "outline"} onClick={() => setWiring(!wiring)} title="Плата моста ↔ EVB, USB-UART, ST-Link">
              Схема соединения
            </Button>
            {isTauri && (
              <Button
                size="sm"
                variant="outline"
                title="Прошивка моста в Pill Studio: SWD, регистры, счётчики g_bridge"
                onClick={async () => {
                  try {
                    await codeCall("open_pill");
                    toast("info", "Pill Studio открывает прошивку моста — регулировку продолжайте здесь");
                  } catch (e) {
                    toast("err", String(e));
                  }
                }}
              >
                Мост в Pill Studio
              </Button>
            )}
            <Button size="sm" icon={<Upload size={14} />} onClick={() => void importPassport()}>
              Загрузить паспорт
            </Button>
            <Button size="sm" icon={<Download size={14} />} onClick={() => void exportPassport()}>
              Сохранить паспорт
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw size={14} />}
              onClick={() => window.confirm("Сбросить поправку опоры и очистить паспорт платы?") && void adj("reset")}
            >
              Сбросить
            </Button>
          </>
        }
      />
      {wiring && (
        <Card title="Как соединить платы" subtitle="Плата моста (Black Pill, Blue Pill…) — SPI к EVB; USB-UART — связь с PLL Studio; ST-Link — прошивка и отладка в Pill Studio">
          <BridgeWiring compact />
        </Card>
      )}

      <Hint>
        Подключение: <b>{linkName}</b>. На симуляторе шаги можно отрепетировать; на плате частотомер и анализатор подключайте к RF_OUTA через аттенюатор.
        {p.date && <> Последнее изменение паспорта: {p.date}.</>}
      </Hint>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="1. Опорный генератор" icon={<Gauge size={15} />} subtitle="Частотомер на RF_OUTA → ошибка опоры в ppm → все частоты считаются от исправленной опоры">
          <Row label="Опора номинал">
            <span className="num">{fmtF(a.ref_hz, 6)} · {snap.settings.ref_source === "tcxo" ? "TCXO на плате" : "SMA J1"}</span>
          </Row>
          <Row label="Поправка" hint="можно ввести вручную">
            <span className="flex items-center gap-2">
              <NumField value={a.ref_ppm} integer={false} step={0.1} min={-200} max={200} unit="ppm" width="w-28" onCommit={(v) => void adj("ref_set", { ppm: v })} />
              <span className="num text-muted">→ {(a.ref_eff / 1e6).toFixed(6)} МГц</span>
            </span>
          </Row>
          <Row label="RF_OUTA сейчас">
            <span className="num font-medium text-rf">{(d.f_out_a / 1e6).toFixed(6)} МГц</span>
          </Row>
          <Row label="Измерено частотомером">
            <span className="flex items-center gap-2">
              <input value={meas} onChange={(e) => (setMeas(e.target.value), setPreview(null))} onKeyDown={(e) => e.key === "Enter" && void doPreview()} placeholder="например 2500.00012" className={cx(inp, "w-40")} />
              <Button size="sm" onClick={() => void doPreview()} disabled={!measHz}>
                Рассчитать
              </Button>
            </span>
          </Row>
          {preview && (
            <div className="mt-2 space-y-2">
              <Hint tone="ok">
                Ошибка опоры <b className="num">{preview.ppm >= 0 ? "+" : ""}{preview.ppm.toFixed(3)} ppm</b> (изменение {preview.delta_ppm >= 0 ? "+" : ""}
                {preview.delta_ppm.toFixed(3)} ppm). После применения студия перестроит RF_OUTA на {fmtF(preview.expected_hz, 6)} с учётом поправки — проверьте частотомером ещё раз.
              </Hint>
              <Button
                variant="primary"
                size="sm"
                onClick={async () => {
                  const r = await adj("ref_apply", { measured_hz: measHz });
                  if (r) {
                    setPreview(null);
                    setMeas("");
                    toast("ok", "Поправка опоры применена");
                  }
                }}
              >
                Применить поправку
              </Button>
            </div>
          )}
          {p.ref_points.length > 0 && (
            <table className="w-full mt-3 text-[12px] num">
              <thead className="text-muted text-left">
                <tr>
                  <th className="font-normal py-1">Дата</th>
                  <th className="font-normal">Ожидалось</th>
                  <th className="font-normal">Измерено</th>
                  <th className="font-normal text-right">ppm</th>
                </tr>
              </thead>
              <tbody>
                {p.ref_points.slice(-6).map((r, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="py-1">{r.date}</td>
                    <td>{fmtF(r.expected_hz, 6)}</td>
                    <td>{fmtF(r.measured_hz, 6)}</td>
                    <td className="text-right">{r.ppm.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="2. Ток накачки ICP" icon={<Activity size={15} />} subtitle={`Фильтр петли платы при fPFD ${fmtF(d.f_pfd, 3)} и N ${d.n_loop.toFixed(2)}: полоса и запас по фазе для каждого кода`}>
          <div className="max-h-[330px] overflow-auto rounded-lg border border-line">
            <table className="w-full text-[12px] num">
              <thead className="text-muted text-left sticky top-0 bg-panel">
                <tr>
                  <th className="font-normal px-2 py-1">ICP</th>
                  <th className="font-normal">мА</th>
                  <th className="font-normal">Полоса</th>
                  <th className="font-normal">Запас по фазе</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {a.icp_rows.map((r) => (
                  <tr key={r.code} className={cx("border-t border-line", r.code === a.icp && "bg-accent/10")}>
                    <td className="px-2 py-1">
                      {r.code} {r.code === a.icp_rec && <Badge tone="ok">рекоменд.</Badge>}
                    </td>
                    <td>{r.icp_ma.toFixed(2)}</td>
                    <td>{(r.fc_hz / 1e3).toFixed(1)} кГц</td>
                    <td className={cx(!r.stable ? "text-err" : r.pm_deg < 40 ? "text-warn" : "text-ok")}>{r.stable ? `${r.pm_deg.toFixed(1)}°` : "неустойчива"}</td>
                    <td className="text-right pr-2">
                      {r.code === a.icp ? (
                        <span className="text-muted">сейчас</span>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => void adj("icp_apply", { code: r.code })}>
                          Установить
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pt-2 text-[11.5px] text-muted">
            Рекомендован код с наибольшим запасом по фазе (в пределах 2°) и самой широкой полосой. Фильтр меняется на экране «Петля ФАПЧ».
          </div>
        </Card>

        <Card
          title="3. Захват по диапазону"
          icon={<Crosshair size={15} />}
          subtitle={a.sim ? "Симулятор: захват, VTUNE и ядро ГУН в каждой точке" : a.readback ? "Плата: захват по DIG_LOCK из чтения R6" : "Этот транспорт не читает захват"}
          actions={
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = (await adj("survey")) as AdjustInfo | null;
                setBusy(false);
                if (r) {
                  const ok = r.passport.survey.filter((s) => s.locked).length;
                  toast(ok === r.passport.survey.length ? "ok" : "err", `Захват в ${ok} из ${r.passport.survey.length} точек`);
                }
              }}
            >
              {busy ? "Проверка…" : "Проверить"}
            </Button>
          }
        >
          {p.survey.length === 0 ? (
            <div className="text-[12.5px] text-muted">
              Точки: {a.survey_points.map((f) => fmtF(f, 0)).join(", ")}. Студия перестроит RF_OUTA в каждую, проверит захват и вернёт прежнюю конфигурацию.
            </div>
          ) : (
            <table className="w-full text-[12px] num">
              <thead className="text-muted text-left">
                <tr>
                  <th className="font-normal py-1">Частота</th>
                  <th className="font-normal">Захват</th>
                  <th className="font-normal">VTUNE</th>
                  <th className="font-normal">Ядро</th>
                  <th className="font-normal">Время</th>
                </tr>
              </thead>
              <tbody>
                {p.survey.map((s, i) => (
                  <tr key={i} className="border-t border-line" title={s.note}>
                    <td className="py-1">{fmtF(s.hz, 3)}</td>
                    <td className={s.locked ? "text-ok" : s.locked === false ? "text-err" : "text-muted"}>{s.locked ? "есть" : s.locked === false ? "нет" : "?"}</td>
                    <td className={cx(s.vtune != null && (s.vtune < 0.5 || s.vtune > 2.5) && "text-warn")}>{s.vtune != null ? `${s.vtune.toFixed(2)} В` : "—"}</td>
                    <td>{s.vco_core ?? "—"}</td>
                    <td>{s.lock_us != null ? `${s.lock_us.toFixed(0)} мкс` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {p.survey_date && <div className="pt-2 text-[11.5px] text-muted">Проверено {p.survey_date}</div>}
        </Card>

        <Card title="4. Уровень выхода" icon={<Waves size={15} />} subtitle="Анализатор спектра или ваттметр на RF_OUTA: измеренный уровень против таблицы PWR / HI_PWR">
          <Row label="Сейчас установлено">
            <span className="num">
              {fmtF(d.f_out_a, 4)} · {d.pwr_a_dbm.toFixed(0)} дБм
            </span>
          </Row>
          <Row label="Измерено" hint="с учётом аттенюатора и кабеля">
            <span className="flex items-center gap-2">
              <input value={lvl.meas} onChange={(e) => setLvl({ meas: e.target.value })} placeholder="3.5" className={cx(inp, "w-24")} />
              <span className="text-muted">дБм</span>
              <Button
                size="sm"
                disabled={!Number.isFinite(parseFloat(lvl.meas.replace(",", ".")))}
                onClick={async () => {
                  const r = await adj("level_add", { hz: d.f_out_a, set_dbm: d.pwr_a_dbm, measured_dbm: parseFloat(lvl.meas.replace(",", ".")) });
                  if (r) setLvl({ meas: "" });
                }}
              >
                Записать точку
              </Button>
            </span>
          </Row>
          {p.levels.length > 0 && (
            <>
              <table className="w-full mt-2 text-[12px] num">
                <thead className="text-muted text-left">
                  <tr>
                    <th className="font-normal py-1">Частота</th>
                    <th className="font-normal">Установлено</th>
                    <th className="font-normal">Измерено</th>
                    <th className="font-normal text-right">Разница</th>
                  </tr>
                </thead>
                <tbody>
                  {p.levels.map((l, i) => (
                    <tr key={i} className="border-t border-line">
                      <td className="py-1">{fmtF(l.hz, 4)}</td>
                      <td>{l.set_dbm.toFixed(1)} дБм</td>
                      <td>{l.measured_dbm.toFixed(1)} дБм</td>
                      <td className="text-right">{(l.measured_dbm - l.set_dbm).toFixed(1)} дБ</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center justify-between pt-2 text-[12px]">
                <span>
                  Средняя поправка уровня: <b className="num">{a.level_offset_db != null ? `${a.level_offset_db >= 0 ? "+" : ""}${a.level_offset_db.toFixed(1)} дБ` : "—"}</b>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void adj("level_clear")}>
                  Очистить
                </Button>
              </div>
            </>
          )}
        </Card>
      </div>

      <Card title="Паспорт платы" subtitle="Хранится вместе с настройками студии и загружается при старте; файл паспорта переносит регулировку на другой компьютер">
        <div className="grid gap-3 md:grid-cols-3 text-[12.5px]">
          <label className="space-y-1">
            <div className="text-muted">Плата</div>
            <input value={info.board} onChange={(e) => setInfo({ ...info, board: e.target.value })} onBlur={saveInfo} placeholder="8V9705x EVB Rev A" className={cx(inp, "w-full")} />
          </label>
          <label className="space-y-1">
            <div className="text-muted">Заводской номер</div>
            <input value={info.serial} onChange={(e) => setInfo({ ...info, serial: e.target.value })} onBlur={saveInfo} placeholder="№ платы" className={cx(inp, "w-full")} />
          </label>
          <label className="space-y-1">
            <div className="text-muted">Примечание</div>
            <input value={info.notes} onChange={(e) => setInfo({ ...info, notes: e.target.value })} onBlur={saveInfo} placeholder="приборы, условия" className={cx(inp, "w-full")} />
          </label>
        </div>
        <div className="flex flex-wrap gap-2 pt-3">
          <Badge tone="accent">опора {a.ref_ppm >= 0 ? "+" : ""}{a.ref_ppm.toFixed(3)} ppm</Badge>
          <Badge tone="muted">ICP {a.icp}</Badge>
          <Badge tone={p.survey.length && p.survey.every((s) => s.locked) ? "ok" : "muted"}>
            захват {p.survey.filter((s) => s.locked).length}/{p.survey.length}
          </Badge>
          <Badge tone="muted">уровень {a.level_offset_db != null ? `${a.level_offset_db.toFixed(1)} дБ` : "—"}</Badge>
        </div>
      </Card>
    </div>
  );
}
