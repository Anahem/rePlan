interface Props {
  title: string;
  milestone?: string;
}

export function Placeholder({ title, milestone }: Props) {
  return (
    <section className="py-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {milestone && (
        <p className="mt-2 text-slate-500 dark:text-slate-400">Coming in {milestone}.</p>
      )}
    </section>
  );
}
