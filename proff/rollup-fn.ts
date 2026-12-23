const prof = await Bun.file(process.argv[2]!).json();
const rules = process.argv.slice(3);
const nodes = new Map<number, any>(prof.nodes.map((n: any) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const totals = new Map<string, number>();
let all = 0;
prof.samples.forEach((id: number, i: number) => {
  const weight = prof.timeDeltas[i] ?? 1000;
  all += weight;
  let label = "other";
  find: for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
    const name = nodes.get(cur).callFrame.functionName;
    for (const rule of rules) if (name === rule) { label = rule; break find; }
  }
  totals.set(label, (totals.get(label) ?? 0) + weight);
});
for (const [label, weight] of [...totals].sort((a, b) => b[1] - a[1])) console.log(((weight / all) * 100).toFixed(1).padStart(5) + "%", (weight / 1e6).toFixed(1).padStart(6) + "s", label);
