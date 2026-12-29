'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { Button, Heading, useMe } from '@/components/ui';
import { api } from '@/lib/api';

type Reply = { id: string; answer: string; confidence: string; provider: string; sources: { title: string; url: string }[] };
type Turn = { question: string; reply?: Reply; error?: string; feedback?: 'good' | 'bad' };
export default function Assistant() {
  const { data: me } = useMe();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const change = (i: number, part: Partial<Turn>) => setTurns((all) => all.map((t, n) => (n === i ? { ...t, ...part } : t)));
  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    const i = turns.length;
    setTurns([...turns, { question }]);
    setBusy(true);
    stop.current = new AbortController();
    try { change(i, { reply: await api('/assistant/ask', 'POST', { question }, stop.current.signal) }); }
    catch (e: any) { change(i, { error: e.name === 'AbortError' ? 'Stopped.' : e.message }); }
    finally { setBusy(false); }
  };
  const rate = async (i: number, feedback: 'good' | 'bad') => {
    const correction = feedback === 'bad' ? prompt('What should the answer be? (optional)') ?? undefined : undefined;
    await api(`/assistant/answers/${turns[i].reply!.id}/feedback`, 'POST', { feedback, correction }).then(() => change(i, { feedback })).catch((e) => change(i, { error: e.message }));
  };
  if (me && !me.aiEnabled) return <Heading title="Assistant" note="The assistant is switched off. All other pages work as usual." />;
  return (
    <div className="max-w-3xl">
      <Heading title="Assistant" note="Ask about company policies, your leave, shift and attendance. Each answer shows where it came from." />
      <div aria-live="polite" className="grid gap-4">{turns.map((t, i) => <article key={i} className="panel"><h2>{t.question}</h2>
        {t.reply ? <><p className="mt-2 whitespace-pre-line">{t.reply.answer}</p>
          {t.reply.sources.length > 0 && <p className="mt-3 text-sm">Found in: {t.reply.sources.map((s, n) => <span key={n}>{n > 0 && ', '}<Link className="link" href={s.url}>{s.title}</Link></span>)}</p>}
          {t.reply.confidence === 'low' && <p className="mt-2 text-sm font-semibold text-warm">This is a weak match. Check the source.</p>}
          <div className="mt-3 flex gap-2">{t.feedback ? <p className="text-sm">Thank you, saved.</p> : <><Button look="plain" onClick={() => rate(i, 'good')}>Helpful</Button><Button look="plain" onClick={() => rate(i, 'bad')}>Wrong</Button></>}</div></>
          : !t.error && <p className="mt-2">Looking… <button className="link" onClick={() => stop.current?.abort()}>Stop</button></p>}
        {t.error && <p role="alert" className="mt-2 text-bad">{t.error}</p>}</article>)}</div>
      <form className="mt-5 flex gap-2" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget; ask(String(new FormData(f).get('q'))); f.reset(); }}><input name="q" maxLength={500} aria-label="Your question" placeholder="Type your question" className="field" /><Button type="submit" disabled={busy}>Ask</Button></form>
      <div className="mt-3 flex flex-wrap gap-2">{['How many leave days do I have left?', 'How is overtime paid?', 'When is the next holiday?', 'Can I work from home?'].map((q) => <button key={q} onClick={() => ask(q)} className="rounded border border-line bg-white px-3 py-1 text-ink hover:border-ink">{q}</button>)}</div>
    </div>
  );
}
