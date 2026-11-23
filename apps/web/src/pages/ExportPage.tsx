import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, ErrorText } from '../components/ui';
import { createExport } from '../lib/analysis';
import { errorText } from '../lib/blocks';
import { useOnline } from '../lib/useOnline';

/** More → Export (SPEC §9): a ZIP made on the server, downloaded once. */
export function ExportPage() {
  const online = useOnline();
  const [photos, setPhotos] = useState(false);
  const make = useMutation({
    mutationFn: () => createExport(photos),
    onSuccess: (r) => {
      // The download link works once; following it at once starts the download.
      window.location.assign(`/api/exports/${r.id}`);
    },
  });
  return (
    <section className="space-y-4 py-6">
      <h1 className="text-2xl font-semibold">Export</h1>
      <Card>
        <p className="text-sm text-slate-700 dark:text-slate-200">
          A ZIP with one CSV per table (latest versions and full history), one row per set in
          sets.csv, the event history, and every block as JSON in the import format. The CSVs open
          in Excel and Alteryx.
        </p>
        <label className="mt-3 flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-5"
            checked={photos}
            onChange={(e) => setPhotos(e.target.checked)}
          />
          Include photos (a much larger file)
        </label>
        <div className="mt-3">
          <Button disabled={!online || make.isPending} onClick={() => make.mutate()}>
            {make.isPending ? 'Preparing…' : 'Download export'}
          </Button>
        </div>
        {make.data && (
          <p role="status" className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            {make.data.filename} ({Math.ceil(make.data.bytes / 1024).toLocaleString('en-GB')} KB).
            The link works once; make a new export to download again.
          </p>
        )}
        {!online && <p className="mt-2 text-xs text-slate-500">Export needs a connection.</p>}
        <ErrorText>{make.error ? errorText(make.error) : null}</ErrorText>
      </Card>
    </section>
  );
}
