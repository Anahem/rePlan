import { APP_NAME } from '@replan/shared';
import { useQuery } from '@tanstack/react-query';
import { fetchHealth } from '../lib/api';

export function Today() {
  const health = useQuery({ queryKey: ['health'], queryFn: fetchHealth, retry: false });
  const today = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  let status = 'Checking server…';
  if (health.isSuccess) status = `Server OK · v${health.data.version}`;
  if (health.isError) status = 'Server unreachable';

  return (
    <section className="py-6">
      <p className="text-sm text-slate-500 dark:text-slate-400">{today}</p>
      <h1 className="mt-1 text-2xl font-semibold">Today</h1>
      <div className="mt-6 rounded-2xl bg-white p-5 shadow-sm dark:bg-slate-800">
        <p className="font-medium">{APP_NAME} is set up.</p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Plans and logging arrive in later milestones.
        </p>
        <p data-testid="server-status" className="mt-4 text-sm">
          {status}
        </p>
      </div>
    </section>
  );
}
