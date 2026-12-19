import { useState } from "react";
import wiringJson from "../../firmware/blackpill_bridge/wiring.json";
import { Hint, cx } from "./ui";

/** Wiring of the Black Pill bridge to the EVB, USB-UART and ST-Link.
 *  The data lives in firmware/blackpill_bridge/wiring.json, which Pill Studio reads too. */

interface Wire {
  pin: string;
  board: string;
  to: string;
  signal: string;
  dir: string;
  color: string;
  note?: string;
}
interface Board {
  id: string;
  name: string;
  side: string;
  note: string;
}
interface Wiring {
  title: string;
  mcu: { name: string; note: string; left: string[]; right: string[]; swd: string[] };
  boards: Board[];
  wires: Wire[];
  steps: string[];
  warnings: string[];
}

export const WIRING = wiringJson as Wiring;

const PIN0 = 100;
const STEP = 20;
const BX0 = 380;
const BX1 = 620;
const LX = 410;
const RX = 590;
const SWD_Y = 520;
const swdX = (i: number) => 455 + i * 30;

const BOX: Record<string, { x0: number; x1: number; y0: number; row: number }> = {
  evb: { x0: 760, x1: 985, y0: 60, row: 40 },
  uart: { x0: 20, x1: 250, y0: 140, row: 40 },
  stlink: { x0: 20, x1: 250, y0: 360, row: 36 },
};

type Where = { x: number; y: number; side: "left" | "right" | "swd" };

function mcuPin(w: Wire, side: string): Where | null {
  const m = WIRING.mcu;
  if (w.board === "stlink") {
    const i = m.swd.indexOf(w.pin);
    return i < 0 ? null : { x: swdX(i), y: SWD_Y, side: "swd" };
  }
  const order: ("left" | "right")[] = side === "left" ? ["left", "right"] : ["right", "left"];
  for (const s of order) {
    const i = m[s].indexOf(w.pin);
    if (i >= 0) return { x: s === "left" ? LX : RX, y: PIN0 + i * STEP, side: s };
  }
  return null;
}

function boardOf(id: string) {
  return WIRING.boards.find((b) => b.id === id);
}

/** Pin label as printed on the Black Pill: A5 → PA5. */
export const pinName = (p: string) => (/^[ABC]\d+$/.test(p) ? `P${p}` : p);

export function BridgeWiring({ compact }: { compact?: boolean }) {
  const [hot, setHot] = useState<number | null>(null);
  const [showSteps, setShowSteps] = useState(!compact);
  const W = WIRING;

  const rowIndex = new Map<number, number>();
  const counters: Record<string, number> = {};
  W.wires.forEach((w, i) => {
    counters[w.board] = (counters[w.board] ?? 0) + 1;
    rowIndex.set(i, counters[w.board] - 1);
  });
  const chan: Record<string, number> = {};

  const paths = W.wires.map((w, i) => {
    const b = boardOf(w.board);
    const box = BOX[w.board];
    const from = mcuPin(w, b?.side ?? "right");
    if (!b || !box || !from) return null;
    const k = (chan[w.board] = (chan[w.board] ?? -1) + 1);
    const ry = box.y0 + 42 + rowIndex.get(i)! * box.row;
    let d: string;
    let end: [number, number];
    if (b.side === "right") {
      const cxp = 640 + k * 14;
      d = `M${from.x},${from.y} H${cxp} V${ry} H${box.x0}`;
      end = [box.x0, ry];
    } else if (from.side === "swd") {
      const cy = 556 + k * 9;
      const cxp = 300 - k * 13;
      d = `M${from.x},${from.y} V${cy} H${cxp} V${ry} H${box.x1}`;
      end = [box.x1, ry];
    } else {
      const cxp = 362 - k * 14;
      d = `M${from.x},${from.y} H${cxp} V${ry} H${box.x1}`;
      end = [box.x1, ry];
    }
    return { d, from, end, ry };
  });

  const used = new Map<string, number>();
  W.wires.forEach((_w, i) => {
    const pth = paths[i];
    if (pth) used.set(`${pth.from.side}:${pth.from.x}:${pth.from.y}`, i);
  });

  const dim = (i: number) => hot !== null && hot !== i;
  const hw = hot !== null ? W.wires[hot] : null;

  const header = (side: "left" | "right") =>
    W.mcu[side].map((p, j) => {
      const x = side === "left" ? LX : RX;
      const y = PIN0 + j * STEP;
      const wi = used.get(`${side}:${x}:${y}`);
      const on = wi !== undefined;
      return (
        <g key={side + j} onMouseEnter={() => on && setHot(wi!)} onMouseLeave={() => setHot(null)} className={on ? "cursor-pointer" : undefined}>
          <circle cx={x} cy={y} r={5.5} fill={on ? W.wires[wi!].color : "var(--panel-3)"} stroke={on ? "var(--fg)" : "var(--line-2)"} strokeWidth={on ? 1.2 : 0.8} opacity={on && dim(wi!) ? 0.35 : 1} />
          <text
            x={side === "left" ? x + 11 : x - 11}
            y={y + 4}
            fontSize={11}
            textAnchor={side === "left" ? "start" : "end"}
            fontWeight={on ? 700 : 400}
            fill={on ? "var(--fg)" : "var(--muted)"}
            fontFamily="ui-monospace, monospace"
          >
            {p}
          </text>
        </g>
      );
    });

  return (
    <div className="flex flex-col gap-3">
      <svg viewBox="0 0 1000 600" className="w-full h-auto select-none">
        {/* Black Pill */}
        <rect x={BX0} y={40} width={BX1 - BX0} height={505} rx={10} fill="#1d3a7a" stroke="#4c6fc0" />
        <rect x={478} y={28} width={44} height={20} rx={5} fill="#9aa3ae" stroke="#5d6570" />
        <text x={500} y={70} textAnchor="middle" fontSize={11} fill="#c9d6f5">
          USB-C
        </text>
        <rect x={465} y={250} width={70} height={70} rx={4} fill="#111" stroke="#333" />
        <text x={500} y={282} textAnchor="middle" fontSize={10} fill="#bbb">
          STM32
        </text>
        <text x={500} y={296} textAnchor="middle" fontSize={10} fill="#bbb">
          F411CEU6
        </text>
        <text x={500} y={225} textAnchor="middle" fontSize={13} fontWeight={700} fill="#fff">
          Black Pill
        </text>
        <circle cx={500} cy={355} r={4} fill="#3b82f6" />
        <text x={500} y={372} textAnchor="middle" fontSize={9.5} fill="#c9d6f5">
          LED C13 — кадр SPI
        </text>
        {header("left")}
        {header("right")}
        <text x={500} y={500} textAnchor="middle" fontSize={10} fill="#c9d6f5">
          SWD
        </text>
        {W.mcu.swd.map((p, j) => {
          const x = swdX(j);
          const wi = used.get(`swd:${x}:${SWD_Y}`);
          const on = wi !== undefined;
          return (
            <g key={"swd" + j} onMouseEnter={() => on && setHot(wi!)} onMouseLeave={() => setHot(null)}>
              <rect x={x - 6} y={SWD_Y - 6} width={12} height={12} fill={on ? W.wires[wi!].color : "var(--panel-3)"} stroke="var(--fg)" strokeWidth={0.8} opacity={on && dim(wi!) ? 0.35 : 1} />
              <text x={x} y={SWD_Y + 22} textAnchor="middle" fontSize={9.5} fill="#c9d6f5" fontFamily="ui-monospace, monospace">
                {p}
              </text>
            </g>
          );
        })}

        {/* wires */}
        {paths.map((p, i) =>
          p ? (
            <g key={"w" + i} onMouseEnter={() => setHot(i)} onMouseLeave={() => setHot(null)} className="cursor-pointer">
              <path d={p.d} fill="none" stroke="transparent" strokeWidth={10} />
              <path
                d={p.d}
                fill="none"
                stroke={W.wires[i].color}
                strokeWidth={hot === i ? 4 : 2.4}
                strokeLinejoin="round"
                strokeDasharray={W.wires[i].dir === "in" ? "7 4" : undefined}
                opacity={dim(i) ? 0.18 : 1}
              />
            </g>
          ) : null,
        )}

        {/* other boards */}
        {W.boards.map((b) => {
          const box = BOX[b.id];
          if (!box) return null;
          const rows = W.wires.map((w, i) => ({ w, i })).filter((r) => r.w.board === b.id);
          const h = 30 + rows.length * box.row + 10;
          const right = b.side === "right";
          return (
            <g key={b.id}>
              <rect x={box.x0} y={box.y0} width={box.x1 - box.x0} height={h} rx={10} fill="var(--panel-2)" stroke={b.id === "evb" ? "var(--accent)" : "var(--line-2)"} />
              <text x={(box.x0 + box.x1) / 2} y={box.y0 + 22} textAnchor="middle" fontSize={12.5} fontWeight={700} fill="var(--fg)">
                {b.name}
              </text>
              {rows.map(({ w, i }, j) => {
                const y = box.y0 + 42 + j * box.row;
                return (
                  <g key={i} onMouseEnter={() => setHot(i)} onMouseLeave={() => setHot(null)} className="cursor-pointer" opacity={dim(i) ? 0.35 : 1}>
                    <circle cx={right ? box.x0 : box.x1} cy={y} r={5} fill={w.color} stroke="var(--fg)" strokeWidth={0.8} />
                    <text x={right ? box.x0 + 12 : box.x1 - 12} y={y + 4} textAnchor={right ? "start" : "end"} fontSize={11.5} fontWeight={600} fill="var(--fg)">
                      {w.to}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        <text x={20} y={595} fontSize={10.5} fill="var(--muted)">
          Сплошная — от Black Pill, пунктир — к Black Pill. Наведите на провод, вывод или строку таблицы.
        </text>
      </svg>

      <div className="min-h-[38px] rounded-lg border border-line bg-panel2 px-3 py-2 text-[12px]">
        {hw ? (
          <span>
            <b className="font-mono" style={{ color: hw.color }}>
              {pinName(hw.pin)}
            </b>{" "}
            ({hw.signal}) {hw.dir === "in" ? "←" : hw.dir === "gnd" ? "—" : "→"} <b>{boardOf(hw.board)?.name}</b>: {hw.to}
            {hw.note ? <span className="text-muted"> · {hw.note}</span> : null}
          </span>
        ) : (
          <span className="text-muted">{W.mcu.note}</span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1 pr-3 font-medium">Black Pill</th>
              <th className="py-1 pr-3 font-medium">Сигнал</th>
              <th className="py-1 pr-3 font-medium">Куда</th>
              <th className="py-1 pr-3 font-medium">Контакт</th>
              <th className="py-1 font-medium">Примечание</th>
            </tr>
          </thead>
          <tbody>
            {W.wires.map((w, i) => (
              <tr key={i} onMouseEnter={() => setHot(i)} onMouseLeave={() => setHot(null)} className={cx("border-t border-line", hot === i && "bg-accent/8")}>
                <td className="py-1 pr-3 font-mono font-semibold">
                  <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: w.color }} />
                  {pinName(w.pin)}
                </td>
                <td className="py-1 pr-3 font-mono text-fg2">{w.signal}</td>
                <td className="py-1 pr-3">{boardOf(w.board)?.name}</td>
                <td className="py-1 pr-3 font-mono">
                  {w.dir === "in" ? "← " : w.dir === "gnd" ? "" : "→ "}
                  {w.to}
                </td>
                <td className="py-1 text-muted">{w.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {W.warnings.map((t) => (
        <Hint key={t} tone="warn">
          {t}
        </Hint>
      ))}

      <div>
        <button className="text-[12px] text-accent hover:underline" onClick={() => setShowSteps(!showSteps)}>
          {showSteps ? "Скрыть порядок подключения" : "Порядок подключения по шагам"}
        </button>
        {showSteps && (
          <ol className="mt-2 list-decimal pl-5 text-[12px] leading-relaxed flex flex-col gap-0.5">
            {W.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        )}
      </div>
      <p className="text-[11px] text-muted">
        {W.boards.map((b) => `${b.name}: ${b.note}`).join(" ")}
      </p>
    </div>
  );
}
