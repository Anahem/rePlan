import { WEEKDAYS, type BlockDefinition, type BlockSession } from '@replan/shared';
import { WEEKDAY_LABELS, durationLabel } from '../lib/blocks';

/** How a slot default is shown: the item name, plus a flag when it needs attention. */
export interface DefaultInfo {
  name: string;
  note?: string;
}

function SessionView({
  session,
  resolve,
}: {
  session: BlockSession;
  resolve: (value: string) => DefaultInfo;
}) {
  return (
    <div className="mt-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
      <p className="font-medium">{session.name}</p>
      <ol className="mt-1 space-y-1.5">
        {session.slots.map((slot) => {
          const item = slot.default !== undefined ? resolve(slot.default) : null;
          return (
            <li key={slot.key} className="text-sm">
              <span className="text-slate-500 dark:text-slate-400">{slot.label}: </span>
              {item ? <span className="font-medium">{item.name}</span> : null}
              {item?.note ? (
                <span className="ml-1 text-xs text-amber-600 dark:text-amber-400">
                  ({item.note})
                </span>
              ) : null}
              {slot.dose ? (
                <span className="block text-slate-700 dark:text-slate-200">
                  {slot.dose}
                  {slot.dose_steps?.map((st) => `; from week ${st.from_week}: ${st.dose}`).join('')}
                </span>
              ) : null}
              {slot.guidance ? (
                <span className="block text-slate-600 italic dark:text-slate-300">
                  {slot.guidance}
                </span>
              ) : null}
              {slot.tags.length > 0 ? (
                <span className="block text-xs text-slate-400">{slot.tags.join(', ')}</span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A block definition by day (SPEC §6 block detail and import preview). */
export function DefinitionView({
  definition,
  resolve,
}: {
  definition: BlockDefinition;
  resolve: (value: string) => DefaultInfo;
}) {
  const { schedule } = definition;
  return (
    <div>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {[definition.purpose_tag, durationLabel(definition.duration), schedule.pattern]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {schedule.pattern === 'daily' ? (
        <div className="mt-3">
          <h3 className="text-sm font-semibold">Every day</h3>
          {schedule.sessions.map((s) => (
            <SessionView key={s.key} session={s} resolve={resolve} />
          ))}
        </div>
      ) : (
        WEEKDAYS.map((day) => (
          <div key={day} className="mt-3">
            <h3 className="text-sm font-semibold">{WEEKDAY_LABELS[day]}</h3>
            {schedule.days[day].length === 0 ? (
              <p className="text-sm text-slate-400">Rest</p>
            ) : (
              schedule.days[day].map((s) => (
                <SessionView key={s.key} session={s} resolve={resolve} />
              ))
            )}
          </div>
        ))
      )}
      {definition.rules.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold">Rules</h3>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {definition.rules.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
