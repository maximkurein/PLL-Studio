import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  CircleCheck,
  CircleX,
  Code2,
  Copy,
  ExternalLink,
  FilePlus2,
  FileCode2,
  FolderOpen,
  LoaderCircle,
  Play,
  RefreshCw,
  Save,
  Settings2,
  Wrench,
  Zap,
} from "lucide-react";
import { useStore } from "../lib/store";
import { codeCall, copyText, isMac, isTauri, rpc } from "../lib/api";
import { fmtF } from "../lib/format";
import type { CodeFile, CodeInfo, CodeJob, CodeProject, PortInfo, ScriptReport } from "../lib/types";
import { Badge, Button, Card, Hint, PageHeader, Select, Toggle, cx } from "../components/ui";
import { BridgeWiring } from "../components/BridgeWiring";

const WEB_KEY = "pll.script";
const WEB_DEFAULT = "# Сценарий регистров 8V97051. ⌘/Ctrl+B — проверить, ⌘/Ctrl+Enter — выполнить.\nfreq 2450 MHz\nlevel 5\nrf on\nwait 20 ms\nexpect lock\n";
const LINE_H = 20; // px, keep in sync with the textarea class

const mod = isMac ? "⌘" : "Ctrl+";
const isScriptPath = (p: string | null) => !p || /\.(pll|txt)$/i.test(p);
const fileManager = isMac ? "Finder" : "Проводнике";

interface Menu {
  x: number;
  y: number;
  file: CodeFile;
  project: CodeProject["id"];
}

export function CodeView() {
  const call = useStore((s) => s.call);
  const toast = useStore((s) => s.toast);
  const snap = useStore((s) => s.snap)!;

  const [info, setInfo] = useState<CodeInfo | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [text, setText] = useState(() => (isTauri ? "" : localStorage.getItem(WEB_KEY) ?? WEB_DEFAULT));
  const [saved, setSaved] = useState(text);
  const [mtime, setMtime] = useState<number | null>(null);
  const [diskChanged, setDiskChanged] = useState(false);
  const [line, setLine] = useState(1);
  const [report, setReport] = useState<ScriptReport | null>(null);
  const [busy, setBusy] = useState<"" | "check" | "run">("");
  const [job, setJob] = useState<CodeJob | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [help, setHelp] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [newName, setNewName] = useState("");

  const ta = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const textRef = useRef(text);
  textRef.current = text;

  const dirty = isTauri && text !== saved;
  const script = isScriptPath(path);
  const settings = info?.settings;

  // ───────────── loading ─────────────

  const refresh = useCallback(async () => {
    if (!isTauri) return null;
    try {
      const i = await codeCall<CodeInfo>("info");
      setInfo(i);
      return i;
    } catch (e) {
      toast("err", String(e));
      return null;
    }
  }, [toast]);

  const openFile = useCallback(
    async (p: string, at?: number) => {
      if (dirty && path && !window.confirm("Изменения в открытом файле не сохранены. Открыть другой и потерять их?")) return;
      try {
        const r = await codeCall<{ text: string; mtime_ms: number | null }>("read", { path: p });
        setPath(p);
        setText(r.text);
        setSaved(r.text);
        setMtime(r.mtime_ms);
        setDiskChanged(false);
        setReport(null);
        localStorage.setItem("pll.code.open", p);
        if (at) setTimeout(() => goLine(at), 30);
      } catch (e) {
        toast("err", String(e));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dirty, path, toast]
  );

  useEffect(() => {
    void (async () => {
      const i = await refresh();
      if (!i) return;
      const all = i.projects.flatMap((p) => p.files);
      const last = localStorage.getItem("pll.code.open");
      const f = all.find((x) => x.path === last) ?? i.projects[0]?.files[0];
      if (f) void openFile(f.path);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isTauri) localStorage.setItem(WEB_KEY, text);
  }, [text]);

  // ───────────── editor helpers ─────────────

  function goLine(n: number) {
    const el = ta.current;
    if (!el) return;
    const lines = textRef.current.split("\n");
    const k = Math.max(1, Math.min(n, lines.length));
    let idx = 0;
    for (let i = 0; i < k - 1; i++) idx += lines[i].length + 1;
    el.focus();
    el.setSelectionRange(idx, idx + lines[k - 1].length);
    el.scrollTop = Math.max(0, (k - 4) * LINE_H);
    setLine(k);
  }

  const updateLine = () => {
    const el = ta.current;
    if (el) setLine(el.value.slice(0, el.selectionStart).split("\n").length);
  };

  const badLines = useMemo(() => {
    const m = new Map<number, string>();
    report?.errors.forEach((s) => m.set(s.line, s.msg));
    report?.steps.filter((s) => !s.ok && s.line > 0).forEach((s) => m.set(s.line, s.msg));
    return m;
  }, [report]);

  // ───────────── actions ─────────────

  const check = useCallback(
    async (src?: string) => {
      setBusy("check");
      try {
        const r = await rpc<ScriptReport>("script_check", { text: src ?? textRef.current });
        setReport(r);
        return r;
      } catch (e) {
        toast("err", String(e));
        return null;
      } finally {
        setBusy("");
      }
    },
    [toast]
  );

  const pollJob = useCallback(async () => {
    for (;;) {
      const j = await codeCall<CodeJob>("job_poll");
      setJob(j);
      if (!j.running) {
        const what: Record<string, [string, string]> = {
          compile: ["Мост собран", "Сборка моста не удалась — см. журнал"],
          flash: [j.ident ? `Мост прошит и ответил: ${j.ident}` : "Мост прошит (OpenOCD: verify OK)", "Прошивка моста не удалась — см. журнал"],
          probe: ["ST-Link видит плату моста", "ST-Link не видит плату — см. журнал"],
          verify: [`Мост ответил: ${j.ident ?? "?"}`, "Мост не ответил на «?» — см. журнал"],
        };
        const [good, bad] = what[j.kind] ?? ["Готово", "Ошибка"];
        toast(j.ok ? "ok" : "err", j.ok ? good : bad);
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }, [toast]);

  const startJob = useCallback(
    async (kind: "compile" | "flash" | "probe" | "verify") => {
      try {
        if ((kind === "flash" || kind === "verify") && snap.link.kind === "serial" && settings?.port && snap.link.name.includes(settings.port)) {
          await call("connect", { kind: "sim" });
          toast("info", "Порт моста освобождён: студия переключена на симулятор");
        }
        const j = await codeCall<CodeJob>("job_start", { kind });
        setJob(j);
        setReport(null);
        await pollJob();
      } catch (e) {
        toast("err", String(e));
      }
    },
    [call, pollJob, settings?.port, snap.link, toast]
  );

  const save = useCallback(async () => {
    if (!isTauri || !path) {
      setSaved(textRef.current);
      if (settings?.autobuild ?? true) void check();
      return;
    }
    try {
      const r = await codeCall<{ mtime_ms: number | null }>("write", { path, text: textRef.current });
      setSaved(textRef.current);
      setMtime(r.mtime_ms);
      setDiskChanged(false);
      if (settings?.autobuild) {
        if (isScriptPath(path)) void check();
        else void startJob("compile");
      } else toast("ok", "Сохранено");
    } catch (e) {
      toast("err", String(e));
    }
  }, [check, path, settings?.autobuild, startJob, toast]);

  const build = useCallback(() => (script ? void check() : void startJob("compile")), [check, script, startJob]);

  const run = useCallback(async () => {
    if (!script) return void startJob("flash");
    if (dirty && isTauri && path) await save();
    setBusy("run");
    const r = await call<{ report: ScriptReport }>("script_run", { text: textRef.current });
    setBusy("");
    if (r) {
      setReport(r.report);
      toast(r.report.ok ? "ok" : "err", r.report.ok ? `Сценарий выполнен на «${r.report.link}»` : "Сценарий остановлен — см. результат");
    }
  }, [call, dirty, path, save, script, startJob, toast]);

  const external = useCallback(
    async (p: string, at = 1, editor?: string) => {
      try {
        const r = await codeCall<{ editor: string }>("open_external", { path: p, line: at, ...(editor ? { editor } : {}) });
        toast("info", `Открыто в ${r.editor}. Сохраните там — студия подхватит файл${settings?.autobuild ? " и проверит его" : ""}.`);
      } catch (e) {
        toast("err", String(e));
      }
    },
    [settings?.autobuild, toast]
  );

  const openPill = async () => {
    try {
      await codeCall("open_pill");
      toast("info", `Pill Studio открывает ${info?.projects[1]?.title ?? "мост"}. Если она уже была открыта — выберите проект ${info?.board ?? ""} в её списке проектов.`);
    } catch (e) {
      toast("err", String(e));
    }
  };

  const setSetting = async (patch: Partial<CodeInfo["settings"]>) => {
    try {
      setInfo(await codeCall<CodeInfo>("set_settings", { patch }));
    } catch (e) {
      toast("err", String(e));
    }
  };

  const loadPorts = useCallback(async () => {
    const p = await call<PortInfo[]>("list_ports", {}, true);
    if (p) setPorts(p);
  }, [call]);

  useEffect(() => {
    if (showSettings) void loadPorts();
  }, [showSettings, loadPorts]);

  const createScript = async () => {
    try {
      const r = await codeCall<{ path: string; info: CodeInfo }>("new", { name: newName });
      setInfo(r.info);
      setNewName("");
      await openFile(r.path);
    } catch (e) {
      toast("err", String(e));
    }
  };

  // ───────────── watch the file on disk (outside editors) ─────────────

  useEffect(() => {
    if (!isTauri || !path) return;
    const id = setInterval(async () => {
      try {
        const r = await codeCall<{ mtime_ms: number | null }>("stat", { path });
        if (r.mtime_ms && mtime && r.mtime_ms !== mtime) {
          if (textRef.current === saved) {
            const f = await codeCall<{ text: string; mtime_ms: number | null }>("read", { path });
            setText(f.text);
            setSaved(f.text);
            setMtime(f.mtime_ms);
            if (settings?.autobuild) {
              if (isScriptPath(path)) void check(f.text);
              else void startJob("compile");
            } else toast("info", "Файл изменён в редакторе — загружен");
          } else setDiskChanged(true);
        }
      } catch {
        /* file removed or renamed: the list refresh shows it */
      }
    }, 1500);
    return () => clearInterval(id);
  }, [check, mtime, path, saved, settings?.autobuild, startJob, toast]);

  // ───────────── keyboard ─────────────

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const m = e.metaKey || e.ctrlKey;
    if (m && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    } else if (m && e.key.toLowerCase() === "b") {
      e.preventDefault();
      build();
    } else if (m && e.key === "Enter") {
      e.preventDefault();
      void run();
    } else if (e.key === "Tab" && !m) {
      e.preventDefault();
      const el = e.currentTarget;
      const s = el.selectionStart;
      const v = el.value.slice(0, s) + "  " + el.value.slice(el.selectionEnd);
      setText(v);
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
  };

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  // ───────────── render ─────────────

  const lines = text.split("\n").length;
  const fileName = path ? path.split(/[\\/]/).pop() : "сценарий.pll";
  const jobBusy = !!job?.running;
  const editors = info?.editors.filter((e) => e.found && e.id !== "auto" && (e.id !== "custom" || settings?.editor_cmd)) ?? [];
  const defaultEditor = info?.editors.find((e) => e.id === settings?.editor)?.label ?? "редакторе";

  return (
    <div className="max-w-[1500px] space-y-4">
      <PageHeader
        title="Правка кода"
        icon={<Code2 size={21} />}
        subtitle={
          <>
            Сценарии регистров 8V97051 и прошивка SPI-моста (Black Pill, Blue Pill или своя плата): правка здесь или в своём редакторе, проверка при
            сохранении, выполнение на плате и «⚡ Собрать и прошить» для моста (make + OpenOCD, как в Pill Studio).
          </>
        }
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<BookOpen size={14} />} onClick={async () => setHelp(help ? null : (await rpc<{ text: string }>("script_help")).text)}>
              Справка по языку
            </Button>
            {isTauri && (
              <Button size="sm" variant="ghost" icon={<Settings2 size={14} />} active={showSettings} onClick={() => setShowSettings(!showSettings)}>
                Настройки
              </Button>
            )}
          </>
        }
      />

      {!isTauri && (
        <Hint tone="warn">
          В браузере доступен один сценарий без файлов: он хранится в этом браузере, проверка и выполнение идут через pll-server. Папки, внешние
          редакторы и прошивка моста работают только в настольном приложении.
        </Hint>
      )}

      {help && (
        <Card title="Язык сценариев (.pll)" icon={<BookOpen size={15} />} actions={<Button size="sm" variant="ghost" onClick={() => setHelp(null)}>Скрыть</Button>}>
          <pre className="text-[12px] leading-[1.55] font-mono whitespace-pre-wrap text-fg2">{help}</pre>
        </Card>
      )}

      {showSettings && settings && info && (
        <SettingsCard info={info} ports={ports} onPorts={loadPorts} onSet={setSetting} />
      )}

      <div className={cx("grid gap-4", isTauri ? "grid-cols-[240px_minmax(0,1fr)]" : "grid-cols-1")}>
        {isTauri && (
          <Card title="Файлы" icon={<FolderOpen size={15} />} bodyClass="px-2 pb-3" actions={<Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} title="Обновить список" onClick={() => void refresh()} />}>
            {info?.projects.map((p) => (
              <div key={p.id} className="mb-3">
                <div className="px-2 pb-1 text-[10.5px] uppercase tracking-wider text-muted font-medium" title={p.dir}>
                  {p.title} <span className="normal-case tracking-normal">· {p.hint}</span>
                </div>
                {p.files.map((f) => (
                  <button
                    key={f.path}
                    onClick={() => void openFile(f.path)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMenu({ x: e.clientX, y: e.clientY, file: f, project: p.id });
                    }}
                    title={`${f.path}\nПравая кнопка — меню`}
                    className={cx(
                      "w-full flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px]",
                      f.path === path ? "bg-panel3 text-fg ring-1 ring-line" : "text-fg2 hover:bg-panel3/70"
                    )}
                  >
                    <FileCode2 size={13} className="shrink-0 text-muted" />
                    <span className="truncate">{f.name}</span>
                    {f.path === path && dirty && <span className="ml-auto text-warn">●</span>}
                  </button>
                ))}
                {p.id === "scripts" && (
                  <div className="flex items-center gap-1 px-1 pt-1.5">
                    <input
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && newName.trim() && void createScript()}
                      placeholder="новый.pll"
                      className="h-7 min-w-0 flex-1 rounded-md bg-panel2 border border-line px-2 text-[12px] outline-none focus:border-accent"
                    />
                    <Button size="sm" variant="ghost" icon={<FilePlus2 size={14} />} title="Создать сценарий" disabled={!newName.trim()} onClick={() => void createScript()} />
                  </div>
                )}
              </div>
            ))}
            <div className="px-2 text-[11px] text-muted leading-snug">Сценарии лежат в {info?.projects[0]?.dir ?? "…"}</div>
          </Card>
        )}

        <div className="space-y-4 min-w-0">
          <Card
            title={
              <span className="flex items-center gap-2">
                {fileName}
                {dirty && <Badge tone="warn">не сохранён</Badge>}
                {!script && info?.sketch_version && <Badge tone="muted">PLLBRIDGE {info.sketch_version} · {info.boards.find((b) => b.id === info.board)?.short ?? ""}</Badge>}
              </span>
            }
            subtitle={path ?? "в памяти браузера"}
            icon={<FileCode2 size={15} />}
            actions={
              <>
                <Button size="sm" icon={<Save size={14} />} onClick={() => void save()} disabled={!dirty && isTauri} title={`Сохранить (${mod}S)`}>
                  Сохранить
                </Button>
                <Button size="sm" icon={busy === "check" || (jobBusy && job?.kind === "compile") ? <LoaderCircle size={14} className="spin" /> : <Wrench size={14} />} onClick={build} disabled={jobBusy || !!busy} title={`${script ? "Проверить на виртуальном кристалле" : "Собрать мост: make (arm-none-eabi-gcc)"} (${mod}B)`}>
                  {script ? "Проверить" : "Собрать"}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={busy === "run" || (jobBusy && job?.kind === "flash") ? <LoaderCircle size={14} className="spin" /> : script ? <Play size={14} /> : <Zap size={14} />}
                  onClick={() => void run()}
                  disabled={jobBusy || !!busy}
                  title={`${script ? `Выполнить на подключении «${snap.link.name}»` : "make + OpenOCD через ST-Link (program, verify, reset), затем ответ моста на «?»"} (${mod}Enter)`}
                >
                  {script ? "Выполнить на плате" : "⚡ Собрать и прошить"}
                </Button>
                {isTauri && path && (
                  <Button size="sm" variant="ghost" icon={<ExternalLink size={14} />} onClick={() => void external(path, line)} title={`Открыть в ${defaultEditor} на строке ${line}`} />
                )}
              </>
            }
          >
            {diskChanged && (
              <div className="mb-2">
                <Hint tone="warn">
                  Файл изменён в другом редакторе, а здесь есть несохранённые правки.{" "}
                  <button className="underline text-accent" onClick={() => void openFile(path!)}>
                    Загрузить с диска
                  </button>{" "}
                  или сохраните свою версию.
                </Hint>
              </div>
            )}
            <div className="flex rounded-lg border border-line bg-panel2 overflow-hidden h-[460px]">
              <div ref={gutter} className="shrink-0 overflow-hidden select-none py-2 text-right font-mono text-[12px] text-muted bg-panel3/50 border-r border-line">
                {Array.from({ length: lines }, (_, i) => {
                  const bad = badLines.get(i + 1);
                  return (
                    <div
                      key={i}
                      title={bad}
                      onClick={() => goLine(i + 1)}
                      style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                      className={cx("px-2 min-w-[44px] cursor-pointer", bad && "bg-err/20 text-err font-semibold", i + 1 === line && !bad && "text-fg")}
                    >
                      {i + 1}
                    </div>
                  );
                })}
              </div>
              <textarea
                ref={ta}
                value={text}
                spellCheck={false}
                onChange={(e) => {
                  setText(e.target.value);
                  updateLine();
                }}
                onKeyDown={onKey}
                onKeyUp={updateLine}
                onClick={updateLine}
                onScroll={(e) => {
                  if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
                }}
                className="flex-1 min-w-0 resize-none bg-transparent py-2 px-3 font-mono text-[12.5px] text-fg outline-none whitespace-pre overflow-auto"
                style={{ lineHeight: `${LINE_H}px` }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-2 text-[11.5px] text-muted">
              <span className="num">
                строка {line} из {lines}
              </span>
              <span>
                <span className="kbd">{mod}S</span> сохранить · <span className="kbd">{mod}B</span> {script ? "проверить" : "собрать"} · <span className="kbd">{mod}Enter</span> {script ? "выполнить" : "прошить"}
              </span>
              {isTauri && settings && (
                <span className="ml-auto">
                  <Toggle checked={settings.autobuild} onChange={(v) => void setSetting({ autobuild: v })} label={script ? "Проверять при сохранении" : "Собирать при сохранении"} />
                </span>
              )}
            </div>
          </Card>

          {script ? (
            <ReportCard report={report} onLine={goLine} link={snap.link.name} />
          ) : (
            <JobCard job={job} info={info} busy={jobBusy} onJob={(k) => void startJob(k)} onPill={() => void openPill()} onSettings={() => setShowSettings(true)} onBoard={(id) => void setSetting({ board: id })} />
          )}
        </div>
      </div>

      {menu && (
        <div
          className="fixed z-50 min-w-[230px] rounded-lg border border-line bg-panel shadow-xl py-1 text-[12.5px]"
          style={{ left: Math.min(menu.x, window.innerWidth - 250), top: Math.min(menu.y, window.innerHeight - 300) }}
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItem onClick={() => (setMenu(null), void openFile(menu.file.path))}>Открыть в студии</MenuItem>
          {editors.map((e) => (
            <MenuItem key={e.id} onClick={() => (setMenu(null), void external(menu.file.path, 1, e.id))}>
              Открыть в {e.label}
            </MenuItem>
          ))}
          <MenuItem onClick={() => (setMenu(null), void codeCall("reveal", { path: menu.file.path }).catch((x) => toast("err", String(x))))}>Показать в {fileManager}</MenuItem>
          <MenuItem
            onClick={async () => {
              setMenu(null);
              toast((await copyText(menu.file.path)) ? "ok" : "err", "Путь скопирован");
            }}
          >
            <Copy size={12} className="inline mr-1" /> Копировать путь
          </MenuItem>
          {menu.project === "scripts" && (
            <>
              <div className="my-1 border-t border-line" />
              <MenuItem
                onClick={async () => {
                  setMenu(null);
                  const f = await codeCall<{ text: string }>("read", { path: menu.file.path });
                  const r = await check(f.text);
                  if (r) toast(r.ok ? "ok" : "err", r.ok ? `${menu.file.name}: проверка пройдена` : `${menu.file.name}: есть ошибки`);
                }}
              >
                Проверить на симуляторе
              </MenuItem>
              <MenuItem
                onClick={async () => {
                  setMenu(null);
                  const f = await codeCall<{ text: string }>("read", { path: menu.file.path });
                  const r = await call<{ report: ScriptReport }>("script_run", { text: f.text });
                  if (r) {
                    setReport(r.report);
                    toast(r.report.ok ? "ok" : "err", `${menu.file.name}: ${r.report.ok ? "выполнен" : "остановлен"}`);
                  }
                }}
              >
                Выполнить на плате
              </MenuItem>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function MenuItem({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full text-left px-3 py-1.5 hover:bg-panel3 text-fg2 hover:text-fg">
      {children}
    </button>
  );
}

function ReportCard({ report, onLine, link }: { report: ScriptReport | null; onLine: (n: number) => void; link: string }) {
  if (!report) {
    return (
      <Card title="Результат" subtitle={`«Проверить» — прогон на виртуальном кристалле, «Выполнить» — на подключении «${link}»`}>
        <div className="text-[12.5px] text-muted">Здесь появятся шаги сценария. Щелчок по шагу переводит курсор на его строку.</div>
      </Card>
    );
  }
  const rows = report.errors.length ? report.errors : report.steps;
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          {report.ok ? <CircleCheck size={15} className="text-ok" /> : <CircleX size={15} className="text-err" />}
          {report.errors.length
            ? `Ошибки в тексте: ${report.errors.length} — ничего не записано`
            : report.dry
              ? report.ok
                ? "Проверка на симуляторе пройдена"
                : "Проверка на симуляторе не прошла"
              : report.ok
                ? `Выполнено на «${report.link}»`
                : `Остановлено на «${report.link}»`}
        </span>
      }
      subtitle={
        report.errors.length
          ? undefined
          : `шагов ${report.steps.length} · записано регистров ${report.writes} · ${report.elapsed_ms.toFixed(0)} мс · RF_OUTA ${fmtF(report.f_out_a, 6)}`
      }
    >
      <div className="rounded-lg border border-line overflow-hidden">
        {rows.map((s, i) => (
          <button
            key={i}
            onClick={() => s.line > 0 && onLine(s.line)}
            className={cx("w-full grid grid-cols-[48px_minmax(0,1fr)_minmax(0,1.3fr)] gap-3 px-3 py-1.5 text-left text-[12px] border-b border-line last:border-0 hover:bg-panel3/60", !s.ok && "bg-err/10")}
          >
            <span className={cx("num", s.ok ? "text-muted" : "text-err font-semibold")}>{s.line > 0 ? s.line : "—"}</span>
            <span className="font-mono truncate">{s.text}</span>
            <span className={cx(s.ok ? "text-fg2" : "text-err")}>{s.msg}</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

function JobCard({
  job,
  info,
  busy,
  onJob,
  onPill,
  onSettings,
  onBoard,
}: {
  job: CodeJob | null;
  info: CodeInfo | null;
  busy: boolean;
  onJob: (k: "probe" | "verify") => void;
  onPill: () => void;
  onSettings: () => void;
  onBoard: (id: string) => void;
}) {
  const box = useRef<HTMLPreElement>(null);
  const [wiring, setWiring] = useState(false);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [job?.lines.length]);
  const s = info?.settings;
  const cur = info?.boards.find((b) => b.id === info.board);
  const missing = info?.tools.filter((t) => !t.path).map((t) => t.name) ?? [];
  const title: Record<string, string> = { compile: "Сборка моста", flash: "Сборка и прошивка моста", probe: "Проверка ST-Link", verify: "Ответ моста" };
  return (
    <Card
      title={job ? `${title[job.kind] ?? job.kind}${job.running ? "…" : job.ok ? " — готово" : " — ошибка"}` : `${info?.projects[1]?.title ?? "Мост"}: сборка и прошивка`}
      subtitle={`ST-Link → SWD ${cur?.short ?? "платы"} · порт моста ${s?.port || "не выбран"}${info?.elf ? " · ELF собран" : ""}`}
      actions={
        <>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onJob("probe")} title={`make probe: OpenOCD видит ${cur?.chip ?? "кристалл"} через ST-Link`}>
            ST-Link
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || !s?.port} onClick={() => onJob("verify")} title="Спросить мост «?» по его порту">
            Спросить «?»
          </Button>
          <Button size="sm" variant="ghost" icon={<Settings2 size={13} />} onClick={onSettings}>
            Порт
          </Button>
          <Button size="sm" variant={wiring ? "primary" : "ghost"} onClick={() => setWiring(!wiring)} title="Как соединить плату моста, EVB, USB-UART и ST-Link">
            Схема соединения
          </Button>
          {info?.pill_studio && (
            <Button size="sm" variant="outline" onClick={onPill} title="Отладка моста по SWD: регистры, g_bridge, сбои">
              Открыть в Pill Studio
            </Button>
          )}
        </>
      }
    >
      {missing.length > 0 && (
        <div className="mb-2">
          <Hint tone="warn">
            Не найдено: {missing.join(", ")}. Это те же инструменты, что у Pill Studio: <span className="kbd">brew install --cask gcc-arm-embedded</span> и{" "}
            <span className="kbd">brew install open-ocd</span>.
          </Hint>
        </div>
      )}
      <Hint>
        «⚡ Собрать и прошить»: <span className="kbd">make</span>, затем <span className="kbd">make flash</span> (OpenOCD через ST-Link: запись, сверка flash,
        сброс) и вопрос «?» мосту по USB-UART — ответ PLLBRIDGE с той же версией, что в исходнике. Как соединить платы — кнопка «Схема соединения».
      </Hint>
      {wiring && (
        <div className="mt-3">
          <BridgeWiring compact board={info?.board ?? undefined} onBoard={onBoard} />
        </div>
      )}
      {job && (
        <pre ref={box} className="mt-3 max-h-[260px] overflow-auto rounded-lg border border-line bg-panel2 p-3 text-[11.5px] font-mono leading-relaxed whitespace-pre-wrap">
          {job.lines.join("\n")}
        </pre>
      )}
    </Card>
  );
}

function SettingsCard({
  info,
  ports,
  onPorts,
  onSet,
}: {
  info: CodeInfo;
  ports: PortInfo[];
  onPorts: () => void;
  onSet: (p: Partial<CodeInfo["settings"]>) => Promise<void>;
}) {
  const s = info.settings;
  const [cmd, setCmd] = useState(s.editor_cmd);
  const [dir, setDir] = useState(s.scripts_dir);
  const inp = "h-8 rounded-lg bg-panel2 border border-line px-2 text-[12.5px] outline-none focus:border-accent";
  const portOpts = [{ value: "", label: "— порт —" }, ...ports.map((p) => ({ value: p.path, label: `${p.path}${p.product ? ` · ${p.product}` : ""}` }))];
  if (s.port && !ports.some((p) => p.path === s.port)) portOpts.push({ value: s.port, label: `${s.port} (не найден)` });
  return (
    <Card title="Настройки правки кода" icon={<Settings2 size={15} />}>
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2 text-[12.5px]">
        <label className="space-y-1">
          <div className="text-muted">Внешний редактор</div>
          <Select
            value={s.editor}
            onChange={(v) => void onSet({ editor: v })}
            options={info.editors.map((e) => ({ value: e.id, label: e.found ? e.label : `${e.label} (не найден)` }))}
            className="w-full"
          />
        </label>
        <label className="space-y-1">
          <div className="text-muted">Своя команда ({"{file}"} и {"{line}"})</div>
          <input value={cmd} onChange={(e) => setCmd(e.target.value)} onBlur={() => cmd !== s.editor_cmd && void onSet({ editor_cmd: cmd })} placeholder='subl {file}:{line}' className={cx(inp, "w-full")} />
        </label>
        <label className="space-y-1">
          <div className="text-muted">Плата моста</div>
          <Select
            value={info.board ?? ""}
            onChange={(v) => void onSet({ board: v })}
            options={info.boards.map((b) => ({ value: b.id, label: `${b.short} · ${b.chip}` }))}
            className="w-full"
          />
        </label>
        <label className="space-y-1">
          <div className="text-muted flex items-center gap-2">
            Порт моста (USB-UART к PA9/PA10)
            <button className="text-accent text-[11.5px]" onClick={(e) => (e.preventDefault(), onPorts())}>
              обновить
            </button>
          </div>
          <Select value={s.port} onChange={(v) => void onSet({ port: v })} options={portOpts} className="w-full" />
        </label>
        <label className="space-y-1 md:col-span-2">
          <div className="text-muted">Папка сценариев (пусто — Документы/PLL Studio/scripts)</div>
          <input value={dir} onChange={(e) => setDir(e.target.value)} onBlur={() => dir !== s.scripts_dir && void onSet({ scripts_dir: dir.trim() })} placeholder="~/Documents/PLL Studio/scripts" className={cx(inp, "w-full")} />
        </label>
      </div>
      <div className="pt-3 text-[11.5px] text-muted">
        {info.tools.map((t) => `${t.name}: ${t.path ? "есть" : "нет"}`).join(" · ")} · мост: {info.projects[1]?.dir}
      </div>
    </Card>
  );
}
