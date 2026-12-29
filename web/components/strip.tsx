/** One day as a line from midnight to midnight (and into the next morning for night shifts). */
export type Bar = { start: number; end: number }; // minutes after midnight; above 1440 means the next day
export function DayStrip({ plan, worked, label }: { plan?: Bar; worked?: Bar; label: string }) {
  const from = 0, to = Math.max(plan?.end ?? 0, worked?.end ?? 0) > 1440 ? 2160 : 1440;
  const place = (b: Bar) => ({ left: `${((b.start - from) / to) * 100}%`, width: `${Math.max(((b.end - b.start) / to) * 100, 0.6)}%` });
  const ticks = Array.from({ length: to / 360 + 1 }, (_, i) => i * 360);
  return (
    <div role="img" aria-label={label}>
      <div className="relative h-12 overflow-hidden rounded-md bg-mist">
        {ticks.slice(1, -1).map((t) => <div key={t} className="absolute inset-y-0 w-px bg-line" style={{ left: `${(t / to) * 100}%` }} />)}
        {plan && <div className="absolute inset-y-1.5 rounded bg-sky" style={place(plan)} />}
        {worked && <div className="absolute inset-y-4 rounded-sm bg-main" style={place(worked)} />}
      </div>
      <div className="relative mt-1 h-5 text-sm text-quiet" aria-hidden="true">{ticks.map((t, i) => <span key={t} className={`absolute ${i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`} style={{ left: `${(t / to) * 100}%` }}>{String((t / 60) % 24).padStart(2, '0')}:00</span>)}</div>
    </div>
  );
}
export const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Turns two clock times into a bar; an end at or before the start belongs to the next day. */
export const bar = (start: string, end: string): Bar => { const s = toMinutes(start), e = toMinutes(end); return { start: s, end: e <= s ? e + 1440 : e }; };
