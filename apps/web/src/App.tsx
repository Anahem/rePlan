import { Route, Routes } from 'react-router';
import { AuthGate } from './components/AuthGate';
import { Layout } from './Layout';
import { BlockBuilder } from './pages/blocks/BlockBuilder';
import { BlockDetailPage } from './pages/blocks/BlockDetailPage';
import { BlocksList } from './pages/blocks/BlocksList';
import { Devices } from './pages/Devices';
import { ImportPage } from './pages/ImportPage';
import { ExportPage } from './pages/ExportPage';
import { SettingsPage } from './pages/Settings';
import { Analysis } from './pages/analysis/Analysis';
import { LibraryItemPage } from './pages/library/LibraryItemPage';
import { LibraryList } from './pages/library/LibraryList';
import { More } from './pages/More';
import { Placeholder } from './pages/Placeholder';
import { Today } from './pages/Today';
import { Timeline } from './pages/Timeline';
import { Composer } from './pages/journal/Composer';
import { MetricsList } from './pages/metrics/MetricsList';
import { MetricPage } from './pages/metrics/MetricPage';
import { ReplanReview } from './pages/replan/ReplanReview';

export function App() {
  return (
    <AuthGate>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Today />} />
          <Route path="timeline" element={<Timeline />} />
          <Route path="journal/new" element={<Composer />} />
          <Route path="blocks" element={<BlocksList />} />
          <Route path="blocks/new" element={<BlockBuilder />} />
          <Route path="blocks/:id" element={<BlockDetailPage />} />
          <Route path="blocks/:id/edit" element={<BlockBuilder />} />
          <Route path="replan/:id" element={<ReplanReview />} />
          <Route path="analysis" element={<Analysis />} />
          <Route path="more" element={<More />} />
          <Route path="more/devices" element={<Devices />} />
          <Route path="more/settings" element={<SettingsPage />} />
          <Route path="more/import" element={<ImportPage />} />
          <Route path="more/export" element={<ExportPage />} />
          <Route path="more/library" element={<LibraryList />} />
          <Route path="more/library/new" element={<LibraryItemPage />} />
          <Route path="more/library/:id" element={<LibraryItemPage />} />
          <Route path="more/metrics" element={<MetricsList />} />
          <Route path="more/metrics/:id" element={<MetricPage />} />
          <Route path="*" element={<Placeholder title="Not found" />} />
        </Route>
      </Routes>
    </AuthGate>
  );
}
