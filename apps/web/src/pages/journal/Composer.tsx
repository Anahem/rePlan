import { dateInPostRange } from '@replan/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { BLOCKS_KEY, BLOCK_KIND_LABELS, deviceToday, listBlocks } from '../../lib/blocks';
import { preparePhoto, savePost, type PreparedPhoto } from '../../lib/journal';

/**
 * Journal composer (SPEC §6, §8): a block (active, or archived when the date is in
 * its range), a date, text and/or photos. Saved through the outbox; photos upload in
 * the background.
 */
export function Composer() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const today = deviceToday();
  const blocks = useQuery({ queryKey: [...BLOCKS_KEY, 'list'], queryFn: listBlocks });
  const [date, setDate] = useState(params.get('date') ?? today);
  const [blockId, setBlockId] = useState(params.get('block') ?? '');
  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<PreparedPhoto[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const options = useMemo(
    () => (blocks.data ?? []).filter((b) => dateInPostRange(date, b, today)),
    [blocks.data, date, today],
  );
  const previews = useMemo(() => photos.map((p) => URL.createObjectURL(p.blob)), [photos]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setPreparing(true);
    setError('');
    try {
      const ready: PreparedPhoto[] = [];
      for (const f of Array.from(files)) ready.push(await preparePhoto(f));
      setPhotos((cur) => [...cur, ...ready].slice(0, 20));
    } catch {
      setError('Could not read that photo.');
    } finally {
      setPreparing(false);
    }
  };

  // The chosen block, or the active one that covers the date.
  const block =
    options.find((b) => b.id === blockId) ??
    options.find((b) => b.status === 'active') ??
    options[0];
  const submit = async () => {
    if (!block) return;
    if (!text.trim() && photos.length === 0) {
      setError('Add some text or a photo.');
      return;
    }
    setBusy(true);
    await savePost({
      blockId: block.id,
      blockName: block.name,
      kind: block.kind,
      date,
      text,
      photos,
    });
    navigate('/timeline');
  };

  return (
    <section className="py-6">
      <Link to="/timeline" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ Timeline
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">New post</h1>
      <div className="mt-4 space-y-4">
        <label className="block text-sm font-medium">
          Date
          <input
            type="date"
            className={inputClass}
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value || today)}
          />
        </label>
        <label className="block text-sm font-medium">
          Block
          <select
            className={inputClass}
            value={block?.id ?? ''}
            onChange={(e) => setBlockId(e.target.value)}
            disabled={options.length === 0}
          >
            {options.length === 0 && <option value="">No block covers this date</option>}
            {options.map((b) => (
              <option key={b.id} value={b.id}>
                {BLOCK_KIND_LABELS[b.kind]}: {b.name}
                {b.status === 'archived' ? ' (archived)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Text
          <textarea
            className={`${inputClass} py-2`}
            rows={4}
            maxLength={5000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div>
          <label className="inline-flex min-h-12 cursor-pointer items-center rounded-xl bg-slate-200 px-4 font-medium dark:bg-slate-700">
            {preparing ? 'Preparing…' : '+ Photos'}
            <input
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              aria-label="Add photos"
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
          {photos.length > 0 && (
            <ul aria-label="Photos to post" className="mt-3 grid grid-cols-3 gap-2">
              {photos.map((p, i) => (
                <li key={p.meta.id} className="relative">
                  <img
                    src={previews[i]}
                    alt="Photo to post"
                    className="aspect-square w-full rounded-lg object-cover"
                  />
                  <button
                    type="button"
                    aria-label="Remove photo"
                    className="absolute top-1 right-1 rounded-full bg-black/60 px-2 text-white"
                    onClick={() => setPhotos((cur) => cur.filter((x) => x !== p))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <ErrorText>{error}</ErrorText>
        <Button disabled={busy || preparing || !block} onClick={() => void submit()}>
          Post
        </Button>
      </div>
    </section>
  );
}
